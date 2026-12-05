import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../../active.ts';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import type { ContextDefinition } from '../../contexts.ts';
import {
  ConfigDirMissingError,
  ContainerNotRunningError,
  InstallMismatchError
} from '../../errors.ts';
import { getConfig, type HaConfig } from '../../ha.ts';
import { redactData, redactText } from '../../redact.ts';
import type { Secret } from '../../secret.ts';
import { runRemote, shellQuote, type SshRunner } from '../../ssh.ts';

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
      ? `Run \`hactl ctx set ${context.name} --install haos\`.`
      : `Run \`hactl ctx set ${context.name} --install docker --container <name>\`.`
  );
}

const versionFile = '/config/.HA_VERSION';

async function checkSsh(
  ssh: SshRunner,
  context: ContextDefinition,
  target: string,
  token: Secret
): Promise<void> {
  const { install } = context;
  if (install.type === 'docker') {
    const inspect = await runRemote(
      ssh,
      target,
      `docker inspect -f '{{.State.Running}}' ${shellQuote(install.container)}`,
      token
    );
    if (inspect.code !== 0 || inspect.stdout.trim() !== 'true') {
      const detail = redactText(inspect.stderr.trim(), token);
      throw new ContainerNotRunningError(
        `container "${install.container}" is not running on ${target}${detail === '' ? '' : `: ${detail}`}`,
        `Start it, or fix the name with \`hactl ctx set ${context.name} --container <name>\`.`
      );
    }
    const read = await runRemote(
      ssh,
      target,
      `docker exec ${shellQuote(install.container)} test -r ${versionFile}`,
      token
    );
    if (read.code !== 0) {
      throw new ConfigDirMissingError(
        `container "${install.container}" on ${target} has no readable ${versionFile}`,
        `Fix the name with \`hactl ctx set ${context.name} --container <name>\`.`
      );
    }
    return;
  }
  const read = await runRemote(ssh, target, `test -r ${versionFile}`, token);
  if (read.code !== 0) {
    throw new ConfigDirMissingError(
      `${target} has no readable ${versionFile}`,
      'Use an SSH add-on that exposes `/config`.'
    );
  }
}

export const verifyCommand = buildCommand<{}, [], HactlContext>({
  docs: {
    brief: 'Check that the active context works: URL, token, install type and SSH access',
    fullDescription: `Check that the active context works: URL, token, install type and SSH access

Checks that the URL answers and accepts the token, and that the install type matches.
With an SSH target, also checks SSH login, the container (docker) and /config.
Prints {"version", "state"} of Home Assistant.`
  },
  parameters: {},
  async func() {
    const active = await resolveActiveContext(this);
    const { context, token } = active;

    const config = await getConfig(this.fetch, active);
    checkInstall(context, config);
    if (context.ssh !== undefined) {
      await checkSsh(this.ssh, context, context.ssh, token);
    }

    printJson(this, redactData({ version: config.version, state: config.state }, token));
  }
});
