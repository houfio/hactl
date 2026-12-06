import { join } from 'node:path';

/** `$XDG_CONFIG_HOME/hactl`, or `~/.config/hactl` when that variable is unset or empty. */
export function configFolder(
  env: Readonly<Record<string, string | undefined>>,
  homedir: string
): string {
  const xdg = env['XDG_CONFIG_HOME'];
  return join(xdg !== undefined && xdg !== '' ? xdg : join(homedir, '.config'), 'hactl');
}

/** `$XDG_STATE_HOME/hactl`, or `~/.local/state/hactl` when that variable is unset or empty. */
export function stateFolder(
  env: Readonly<Record<string, string | undefined>>,
  homedir: string
): string {
  const xdg = env['XDG_STATE_HOME'];
  return join(xdg !== undefined && xdg !== '' ? xdg : join(homedir, '.local', 'state'), 'hactl');
}

export function contextsPath(folder: string): string {
  return join(folder, 'contexts.json');
}

export function globalSettingsPath(folder: string): string {
  return join(folder, 'config.json');
}
