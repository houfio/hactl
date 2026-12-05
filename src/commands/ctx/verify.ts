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
import { redactText } from '../../redact.ts';
import type { Secret } from '../../secret.ts';
import { runRemote, shellQuote, type SshRunner } from '../../ssh.ts';
import { openHa } from '../../ws.ts';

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
        `Check that it is running and the SSH user can run docker. To correct its name, use \`hactl ctx set ${context.name} --container <name>\`.`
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
        `Check that /config is readable. If this is not the Home Assistant container, use \`hactl ctx set ${context.name} --container <name>\`.`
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
    brief:
      'Check that the active context works: URL, token, install type, WebSocket and SSH access',
    fullDescription: `Check that the active context works: URL, token, install type, WebSocket and SSH access

Checks that /api/config answers and accepts the token. Expects the hassio component for
haos and its absence for docker; a mismatch fails with install_mismatch. Then opens a
WebSocket connection and authenticates with the token, and closes it.
With an SSH target, also checks noninteractive SSH login and a readable /config/.HA_VERSION
(inside the running container for docker). If no SSH target is set, those checks are skipped.
Checks stop at the first failure. Prints {"http": true, "websocket": true} as JSON,
plus "ssh": true when SSH is configured. Use \`hactl overview\` for the instance's state.`
  },
  parameters: {},
  async func() {
    const active = await resolveActiveContext(this);
    const { context, token } = active;

    const config = await getConfig(this.fetch, active);
    checkInstall(context, config);
    (await openHa(this.connect, active)).close();
    if (context.ssh !== undefined) {
      await checkSsh(this.ssh, context, context.ssh, token);
    }

    printJson(this, {
      http: true,
      websocket: true,
      ...(context.ssh === undefined ? {} : { ssh: true })
    });
  }
});
