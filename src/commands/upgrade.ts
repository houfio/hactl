import { randomBytes } from 'node:crypto';
import { access, chmod, constants, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import pkg from '../../package.json' with { type: 'json' };
import { printJson, type HactlContext } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import {
  DownloadFailedError,
  NotABinaryError,
  NotFoundError,
  UnreachableError,
  UpgradeNotWritableError,
  UsageError
} from '../core/errors.ts';
import { errorMessage, sha256 } from '../core/util.ts';
import { runTool } from '../ha/run.ts';

export const upgradeCommand = buildCommand<{}, [string?], HactlContext>({
  docs: {
    brief: 'Upgrade hactl to the latest or a given release',
    fullDescription: page({
      notice: `Replaces the local standalone binary. No Home Assistant connection required.`,
      examples: [`hactl upgrade`, `hactl upgrade 0.9.0`],
      details: `Without a version, installs the latest release. A version like 0.9.0 or v0.9.0
installs that release, older ones included (three numeric components). An
already-installed release replaces nothing. A downloaded binary must match
GitHub's SHA-256 digest and report the expected version before replacing the
current binary.

Only works on a release binary and needs write access to its directory. No
context is used. The GitHub lookup times out after 10 seconds and the download
after 5 minutes. On success prints {"from", "to"} as JSON version strings, even
when equal. Update an npm install with \`npm install -g hactl@latest\` instead.`
    })
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Release version, with or without a leading v',
          placeholder: 'version',
          parse: parseVersion,
          optional: true
        }
      ]
    }
  },
  async func(_flags, version) {
    printJson(this, await upgrade(this, version));
  }
});

const apiBase = 'https://api.github.com/repos/houfio/hactl/releases';
const lookupTimeoutMs = 10_000;
const downloadTimeoutMs = 300_000;
const writableHint = 'Rerun with permission to write there, or reinstall into a folder you own.';

const release = type({
  tag_name: 'string',
  assets: type({ name: 'string', digest: 'string | null', browser_download_url: 'string' }).array()
});

interface UpgradeResult {
  readonly from: string;
  readonly to: string;
}

export function parseVersion(raw: string): string {
  const version = raw.startsWith('v') ? raw.slice(1) : raw;
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new UsageError(`"${raw}" is not a version`, 'Use a release version such as 0.2.0.');
  }
  return version;
}

function describeCause(exc: unknown): string {
  return errorMessage(exc instanceof Error && exc.cause instanceof Error ? exc.cause : exc);
}

async function lookup(context: HactlContext, requested: string | undefined) {
  const url = requested === undefined ? `${apiBase}/latest` : `${apiBase}/tags/v${requested}`;
  let response: Response;
  try {
    response = await context.fetch(url, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'hactl' },
      signal: AbortSignal.timeout(lookupTimeoutMs)
    });
  } catch (exc) {
    throw new UnreachableError(`cannot reach GitHub: ${describeCause(exc)}`);
  }
  if (response.status === 404) {
    throw new NotFoundError(
      requested === undefined ? 'no release found' : `no release v${requested} found`
    );
  }
  if (!response.ok) {
    throw new UnreachableError(
      `GitHub answered HTTP ${response.status} for the release lookup`,
      response.status === 403 || response.status === 429
        ? 'Wait for GitHub’s anonymous rate limit to reset before retrying.'
        : undefined
    );
  }
  const body = release(await response.json().catch(() => undefined));
  if (body instanceof type.errors) {
    throw new UnreachableError('GitHub answered the release lookup with an unexpected body');
  }
  const assetName = `hactl-${context.platform}`;
  const asset = body.assets.find((candidate) => candidate.name === assetName);
  if (asset === undefined) {
    throw new NotFoundError(`release ${body.tag_name} has no ${assetName} binary`);
  }
  return { version: parseVersion(body.tag_name), asset };
}

async function download(context: HactlContext, url: string): Promise<Uint8Array> {
  try {
    const response = await context.fetch(url, { signal: AbortSignal.timeout(downloadTimeoutMs) });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  } catch (exc) {
    throw new DownloadFailedError(`downloading ${url} failed: ${describeCause(exc)}`);
  }
}

export async function upgrade(
  context: HactlContext,
  requested: string | undefined
): Promise<UpgradeResult> {
  const binary = context.binary;
  if (binary === undefined) {
    throw new NotABinaryError(
      'hactl is not running as a release binary',
      'Update an npm install with `npm install -g hactl@latest`, or a checkout with git.'
    );
  }
  const folder = dirname(binary);
  await access(folder, constants.W_OK).catch(() => {
    throw new UpgradeNotWritableError(`${folder} is not writable`, writableHint);
  });

  const { version, asset } = await lookup(context, requested);
  const from = pkg.version;
  if (version === from) {
    return { from, to: version };
  }

  const bytes = await download(context, asset.browser_download_url);
  if (asset.digest === null || !asset.digest.startsWith('sha256:')) {
    throw new DownloadFailedError(`GitHub lists no SHA-256 digest for ${asset.name}`);
  }
  if (sha256(bytes) !== asset.digest.slice('sha256:'.length)) {
    throw new DownloadFailedError(`${asset.name} does not match its published digest`);
  }

  // Same folder as the binary, so the final rename stays on one filesystem and is atomic.
  const temp = join(folder, `.hactl.${randomBytes(6).toString('hex')}`);
  try {
    await writeFile(temp, bytes);
    await chmod(temp, 0o755);
    const check = await runTool(temp, ['--version'], context.env).catch(() => undefined);
    if (check?.code !== 0 || check.stdout.toString('utf8').trim() !== version) {
      throw new DownloadFailedError(
        `the downloaded binary did not report version ${version}` +
          (check?.stderr.trim() ? `: ${check.stderr.trim()}` : '')
      );
    }
    await rename(temp, binary);
  } catch (exc) {
    await rm(temp, { force: true }).catch(() => undefined);
    if (exc instanceof DownloadFailedError) {
      throw exc;
    }
    throw new UpgradeNotWritableError(
      `cannot replace ${binary}: ${describeCause(exc)}`,
      writableHint
    );
  }
  return { from, to: version };
}
