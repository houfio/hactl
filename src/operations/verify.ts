import {
  ConfigDirMissingError,
  ContainerNotRunningError,
  InstallMismatchError
} from '../core/errors.ts';
import { getConfig, type HaConfig, type ConnectionEnv } from '../ha/http.ts';
import { runRemote, shellQuote, type ConfigScope, type SshRunner } from '../ha/ssh.ts';
import { openHa } from '../ha/websocket.ts';
import { resolveActiveContext } from '../local/active.ts';
import type { ContextDefinition } from '../local/contexts.ts';

/** A Supervisor (so HAOS) is present exactly when HA loads the `hassio` component. */
function checkInstall(context: ContextDefinition, config: HaConfig): void {
  if (!context.ssh) return;
  const supervised = config.components.includes('hassio');
  if (supervised === (context.ssh.install === 'haos')) {
    return;
  }
  throw new InstallMismatchError(
    `context "${context.name}" has install ${context.ssh.install}, but Home Assistant ${
      supervised ? 'reports' : 'does not report'
    } the hassio component`,
    supervised
      ? `Run \`hactl context set ${context.name} --install haos\`.`
      : `Run \`hactl context set ${context.name} --install docker --container <name>\`.`
  );
}

const versionFile = '/config/.HA_VERSION';

async function checkSsh(ssh: SshRunner, name: string, scope: ConfigScope): Promise<void> {
  const { target } = scope;
  if (scope.install === 'docker') {
    const container = scope.container;
    const inspect = await runRemote(
      ssh,
      target,
      `docker inspect -f '{{.State.Running}}' ${shellQuote(container)}`
    );
    if (inspect.code !== 0 || inspect.stdout.toString('utf8').trim() !== 'true') {
      const detail = inspect.stderr.trim();
      throw new ContainerNotRunningError(
        `container "${container}" is not running on ${target}${detail === '' ? '' : `: ${detail}`}`,
        `Check that the container is running and your SSH login can run Docker, or correct the name with \`hactl context set ${name} --container <name>\`.`
      );
    }
    const read = await runRemote(
      ssh,
      target,
      `docker exec ${shellQuote(container)} test -r ${versionFile}`
    );
    if (read.code !== 0) {
      throw new ConfigDirMissingError(
        `container "${container}" on ${target} has no readable ${versionFile}`,
        `Check that /config is readable, or select the Home Assistant container with \`hactl context set ${name} --container <name>\`.`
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

export async function verifyContext(deps: ConnectionEnv & { fetch: typeof fetch; ssh: SshRunner }) {
  const active = await resolveActiveContext(deps, 'read');
  const { context } = active;

  const config = await getConfig(deps.fetch, active);
  checkInstall(context, config);
  (await openHa(deps.connect, active)).close();
  if (context.ssh !== undefined) {
    await checkSsh(deps.ssh, context.name, context.ssh);
  }

  return {
    http: true,
    websocket: true,
    ...(context.ssh === undefined ? {} : { ssh: true })
  };
}
