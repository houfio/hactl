/**
 * Builds hactl as Node single executable applications (SEA) for every release target.
 *
 * Run `npm run build` first; this injects `dist/cli.js` into the official Node binary of each
 * target, signs the darwin binary ad hoc, and writes `SHA256SUMS`. All targets build on any host.
 *
 * Usage: node scripts/build-sea.ts [target...]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const targets = ['darwin-arm64', 'linux-x64', 'linux-arm64'] as const;
type Target = (typeof targets)[number];

const root = resolve(import.meta.dirname, '..');
const bundle = join(root, 'dist', 'cli.js');
const outDir = join(root, 'dist', 'release');
const cacheDir = join(root, '.cache', 'node');

function fail(message: string): never {
  console.error(`build-sea: ${message}`);
  process.exit(1);
}

function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) {
    fail(`download failed: ${url} (${response.status})`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

function hasCommand(command: string): boolean {
  try {
    execFileSync('which', [command], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Returns the path of `bin/node` for a target, downloading and verifying it on first use. */
async function nodeBinary(version: string, target: Target, sums: string): Promise<string> {
  const name = `node-${version}-${target}`;
  const binary = join(cacheDir, name, 'bin', 'node');
  if (existsSync(binary)) {
    return binary;
  }
  const archive = `${name}.tar.gz`;
  const expected = sums
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .find(([, file]) => file === archive)?.[0];
  if (expected === undefined) {
    fail(`${archive} is not listed in SHASUMS256.txt for ${version}`);
  }
  console.error(`build-sea: downloading ${archive}`);
  const data = await download(`https://nodejs.org/dist/${version}/${archive}`);
  if (sha256(data) !== expected) {
    fail(`checksum mismatch for ${archive}`);
  }
  await mkdir(cacheDir, { recursive: true });
  const archivePath = join(cacheDir, archive);
  await writeFile(archivePath, data);
  execFileSync('tar', ['-xzf', archivePath, '-C', cacheDir, `${name}/bin/node`]);
  await rm(archivePath);
  return binary;
}

function sign(file: string): void {
  if (process.platform === 'darwin') {
    execFileSync('codesign', ['--sign', '-', '--force', file], { stdio: 'inherit' });
  } else if (hasCommand('rcodesign')) {
    execFileSync('rcodesign', ['sign', file], { stdio: 'inherit' });
  } else {
    fail('rcodesign is needed to sign the darwin binary on this host; install apple-codesign');
  }
}

async function build(version: string, target: Target, sums: string): Promise<string> {
  const executable = await nodeBinary(version, target, sums);
  const output = join(outDir, `hactl-${target}`);
  const work = await mkdtemp(join(tmpdir(), 'hactl-sea-'));
  try {
    const config = join(work, 'sea-config.json');
    await writeFile(
      config,
      JSON.stringify({
        main: bundle,
        mainFormat: 'module',
        executable,
        output,
        useCodeCache: false,
        useSnapshot: false,
        disableExperimentalSEAWarning: true,
        execArgvExtension: 'none'
      })
    );
    execFileSync(process.execPath, ['--build-sea', config], {
      stdio: ['ignore', 'ignore', 'inherit']
    });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  if (target.startsWith('darwin-')) {
    sign(output);
  }
  console.error(`build-sea: built ${output}`);
  return output;
}

async function main(): Promise<void> {
  const requested = process.argv.slice(2);
  const unknown = requested.filter((t) => !(targets as readonly string[]).includes(t));
  if (unknown.length > 0) {
    fail(`unknown target ${unknown.join(', ')}; expected one of ${targets.join(', ')}`);
  }
  const selected = requested.length > 0 ? (requested as Target[]) : [...targets];

  const pinned = `v${(await readFile(join(root, '.node-version'), 'utf8')).trim()}`;
  if (process.version !== pinned) {
    fail(
      `running Node ${process.version}, but .node-version pins ${pinned}; the SEA blob must match the injected binary`
    );
  }
  if (!existsSync(bundle)) {
    fail('dist/cli.js is missing; run npm run build first');
  }

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const sums = new TextDecoder().decode(
    await download(`https://nodejs.org/dist/${pinned}/SHASUMS256.txt`)
  );

  const lines = await Promise.all(
    selected.map(async (target) => {
      const output = await build(pinned, target, sums);
      return `${sha256(await readFile(output))}  hactl-${target}`;
    })
  );
  await writeFile(join(outDir, 'SHA256SUMS'), `${lines.join('\n')}\n`);
}

await main();
