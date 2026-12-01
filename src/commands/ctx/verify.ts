import { buildCommand } from '@stricli/core';
import { resolveActiveContext, resolveNamedContext } from '../../active.ts';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { parseContextName, type ResolvedContext } from '../../contexts.ts';
import {
  ConfigDirMissingError,
  ContainerNotRunningError,
  InstallMismatchError,
  UsageError
} from '../../errors.ts';
import { getConfig, type HaConfig } from '../../ha.ts';
import { runRemote, shellQuote, type SshRunner } from '../../ssh.ts';
import { contextFlag } from '../flags.ts';

/** A Supervisor (so HAOS) is present exactly when HA loads the `hassio` component. */
function checkInstall(context: ResolvedContext, config: HaConfig): void {
  const supervised = config.components.includes('hassio');
  if (supervised === (context.install === 'haos')) {
    return;
  }
  const actual = supervised ? 'haos' : 'docker';
  throw new InstallMismatchError(
    `context "${context.name}" has install ${context.install}, but Home Assistant ${
      supervised ? 'reports' : 'does not report'
    } the hassio component`,
    `Run \`hactl ctx set ${context.name} --install ${actual}\` if this is a ${actual} install.`
  );
}

async function checkSsh(ssh: SshRunner, context: ResolvedContext, target: string): Promise<void> {
  if (context.install === 'docker') {
    const inspect = await runRemote(
      ssh,
      target,
      `docker inspect -f '{{.State.Running}}' ${shellQuote(context.container)}`
    );
    if (inspect.code !== 0 || inspect.stdout.trim() !== 'true') {
      const detail = inspect.stderr.trim();
      throw new ContainerNotRunningError(
        `container "${context.container}" is not running on ${target}${detail === '' ? '' : `: ${detail}`}`,
        `Start the container, check the name with \`hactl ctx set ${context.name} --container <name>\`, or make sure the SSH user may run docker.`
      );
    }
  }
  const marker = `${context.configDir.replace(/\/+$/, '')}/.HA_VERSION`;
  const read = await runRemote(ssh, target, `test -r ${shellQuote(marker)}`);
  if (read.code !== 0) {
    throw new ConfigDirMissingError(
      `${context.configDir} on ${target} is not a readable Home Assistant config folder (no ${marker})`,
      `Set the right folder with \`hactl ctx set ${context.name} --config-dir <path>\`.`
    );
  }
}

export const verifyCommand = buildCommand<
  { readonly context?: string },
  [string | undefined],
  HactlContext
>({
  docs: { brief: 'Check that a context works: URL, token, install type and SSH access' },
  parameters: {
    flags: { context: contextFlag },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Context name (default: the active context)',
          placeholder: 'name',
          parse: parseContextName,
          optional: true
        }
      ]
    }
  },
  async func(flags, name) {
    if (name !== undefined && flags.context !== undefined) {
      throw new UsageError(
        'give a context name or --context, not both',
        `Run \`hactl ctx verify ${name}\`.`
      );
    }
    const { context, token } =
      name === undefined
        ? await resolveActiveContext(this, flags)
        : await resolveNamedContext(this, name);

    const config = await getConfig(this.fetch, context, token);
    checkInstall(context, config);
    if (context.ssh !== undefined) {
      await checkSsh(this.ssh, context, context.ssh);
    }

    printJson(this, {
      context: context.name,
      url: context.url,
      install: context.install,
      version: config.version,
      state: config.state,
      ...(context.ssh === undefined
        ? {}
        : {
            ssh: context.ssh,
            configDir: context.configDir,
            ...(context.install === 'docker' ? { container: context.container } : {})
          })
    });
  }
});
