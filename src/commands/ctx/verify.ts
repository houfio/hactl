import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../cli/context.ts';
import { printJson } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import {
  ConfigDirMissingError,
  ContainerNotRunningError,
  InstallMismatchError
} from '../../core/errors.ts';
import { getConfig, type HaConfig } from '../../ha/http.ts';
import { runRemote, shellQuote, type SshRunner } from '../../ha/ssh.ts';
import { openHa } from '../../ha/websocket.ts';
import { resolveActiveContext } from '../../local/active.ts';
import type { ContextDefinition } from '../../local/contexts.ts';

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

async function checkSsh(ssh: SshRunner, context: ContextDefinition, target: string): Promise<void> {
  const { install } = context;
  if (install.type === 'docker') {
    const inspect = await runRemote(
      ssh,
      target,
      `docker inspect -f '{{.State.Running}}' ${shellQuote(install.container)}`
    );
    if (inspect.code !== 0 || inspect.stdout.toString('utf8').trim() !== 'true') {
      const detail = inspect.stderr.trim();
      throw new ContainerNotRunningError(
        `container "${install.container}" is not running on ${target}${detail === '' ? '' : `: ${detail}`}`,
        `Check that the container is running and your SSH login can run Docker, or correct the name with \`hactl ctx set ${context.name} --container <name>\`.`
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
        `Check that /config is readable, or select the Home Assistant container with \`hactl ctx set ${context.name} --container <name>\`.`
      );
    }
    return;
  }
  const read = await runRemote(ssh, target, `test -r ${versionFile}`);
  if (read.code !== 0) {
    throw new ConfigDirMissingError(
      `${target} has no readable ${versionFile}`,
      'Use an SSH app (add-on) that exposes `/config`.'
    );
  }
}

export const verifyCommand = buildCommand<{}, [], HactlContext>({
  docs: {
    brief: 'Verify connections and install type for the active context',
    fullDescription: page({
      examples: [`hactl ctx verify`],
      details: `Checks that /api/config answers without a redirect and accepts the token, that the
install type matches (the hassio component for haos, its absence for docker, a
mismatch fails with install_mismatch), and that WebSocket authentication works. With
an SSH target it also checks noninteractive login with a known host key and a readable
/config/.HA_VERSION. For docker, inside a running container your SSH user may inspect.
Without an SSH target those checks are skipped. Checks stop at the first failure.

Prints {"http": true, "websocket": true} as JSON, plus "ssh": true when SSH is
configured. \`hactl overview\` reports the instance's state.`
    })
  },
  parameters: {},
  async func() {
    const active = await resolveActiveContext(this);
    const { context } = active;

    const config = await getConfig(this.fetch, active);
    checkInstall(context, config);
    (await openHa(this.connect, active)).close();
    if (context.ssh !== undefined) {
      await checkSsh(this.ssh, context, context.ssh);
    }

    printJson(this, {
      http: true,
      websocket: true,
      ...(context.ssh === undefined ? {} : { ssh: true })
    });
  }
});
