import { buildCommand } from '@stricli/core';
import { resolveActiveContext, resolveNamedContext } from '../../active.ts';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import type { ContextDefinition } from '../../contexts.ts';
import {
  ConfigDirMissingError,
  ContainerNotRunningError,
  InstallMismatchError,
  UsageError
} from '../../errors.ts';
import { getConfig, type HaConfig } from '../../ha.ts';
import { runRemote, shellQuote, type SshRunner } from '../../ssh.ts';
import { contextFlag, contextNameParameter } from '../flags.ts';

/** A Supervisor (so HAOS) is present exactly when HA loads the `hassio` component. */
function checkInstall(context: ContextDefinition, config: HaConfig): void {
  const supervised = config.components.includes('hassio');
  if (supervised === (context.install.type === 'haos')) {
    return;
  }
  throw new InstallMismatchError(
    `context "${context.name}" has install ${context.install.type}, but Home Assistant ${
      supervised ? 'reports' : 'does not report'
    } the hassio component`,
    supervised
      ? `Run \`hactl ctx set ${context.name} --install haos\` if this is a haos install.`
      : `Run \`hactl ctx set ${context.name} --install docker --container <name>\` if this is a docker install.`
  );
}

const versionFile = '/config/.HA_VERSION';

async function checkSsh(ssh: SshRunner, context: ContextDefinition, target: string): Promise<void> {
  const { install } = context;
  if (install.type === 'docker') {
    const inspect = await runRemote(
      ssh,
      target,
      `docker inspect -f '{{.State.Running}}' ${shellQuote(install.container)}`
    );
    if (inspect.code !== 0 || inspect.stdout.trim() !== 'true') {
      const detail = inspect.stderr.trim();
      throw new ContainerNotRunningError(
        `container "${install.container}" is not running on ${target}${detail === '' ? '' : `: ${detail}`}`,
        `Start the container, check the name with \`hactl ctx set ${context.name} --container <name>\`, or make sure the SSH user may run docker.`
      );
    }
    const read = await runRemote(
      ssh,
      target,
      `docker exec ${shellQuote(install.container)} test -r ${versionFile}`
    );
    if (read.code !== 0) {
      throw new ConfigDirMissingError(
        `container "${install.container}" on ${target} has no readable ${versionFile}`,
        `Check that \`--container\` names the Home Assistant container: \`hactl ctx set ${context.name} --container <name>\`.`
      );
    }
    return;
  }
  const read = await runRemote(ssh, target, `test -r ${versionFile}`);
  if (read.code !== 0) {
    throw new ConfigDirMissingError(
      `${target} has no readable ${versionFile}`,
      'The SSH add-on must expose the Home Assistant config at /config; use an SSH add-on that maps it.'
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
          ...contextNameParameter,
          brief: 'Context name (default: the active context)',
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

    printJson(this, { version: config.version, state: config.state });
  }
});
