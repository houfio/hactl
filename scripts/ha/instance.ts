import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pendingSteps, signIn, waitFor } from './onboarding.ts';

const image = `ghcr.io/home-assistant/home-assistant:${process.env['HA_VERSION'] || '2026.12'}`;
const root = fileURLToPath(new URL('../../', import.meta.url));

/** Container names differ per checkout and purpose, so instances never share state. */
export const instanceName = (purpose: string) =>
  `hactl-${purpose}-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`;
const sidecarOf = (name: string) => `${name}-ssh`;

function docker(...args: string[]): string {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  }).trim();
}

/** The image and state of a container, or nothing when it does not exist. */
function inspect(name: string) {
  const [found, state] = docker(
    'ps',
    '-a',
    '--filter',
    `name=^/${name}$`,
    '--format',
    '{{.Image}} {{.State}}'
  ).split(' ');
  return found ? { image: found, running: state === 'running' } : undefined;
}

/** What the SSH container needs to reach the engine through its socket. */
function engineAccess(): string[] {
  const info = JSON.parse(docker('info', '--format', 'json')) as {
    host?: { remoteSocket?: { path?: string } };
  };
  // Only Podman reports its socket. Its machine enforces SELinux, which would deny the connection.
  const socket = info.host?.remoteSocket?.path?.replace('unix://', '');
  return socket === undefined
    ? ['--volume', '/var/run/docker.sock:/var/run/docker.sock']
    : ['--volume', `${socket}:/var/run/docker.sock`, '--security-opt', 'label=disable'];
}

const serveSsh = `set -e
apk add -q --no-cache openssh-server docker-cli
ssh-keygen -A >/dev/null
exec /usr/sbin/sshd -D -e`;

const authorize = `umask 077
mkdir -p /root/.ssh
grep -qxF "$KEY" /root/.ssh/authorized_keys 2>/dev/null || echo "$KEY" >> /root/.ssh/authorized_keys`;

/** Starts SSH access next to an instance. Without a key it only restarts what is already there. */
async function startSidecar(name: string, keyPath: string | undefined) {
  const existing = inspect(name);
  if (!existing) {
    if (keyPath === undefined) return;
    const command = ['alpine:3', 'sh', '-c', serveSsh];
    docker('create', '--name', name, '--publish', '127.0.0.1::22', ...engineAccess(), ...command);
  }
  if (!existing?.running) docker('start', name);
  await waitFor(`SSH in ${name}`, 120, () => {
    const probe = spawnSync('docker', ['exec', name, 'pidof', 'sshd']);
    return probe.status === 0 || undefined;
  });
  if (keyPath !== undefined) {
    const key = readFileSync(keyPath, 'utf8').trim();
    if (!/^(ssh|ecdsa|sk)-\S+ \S+.*$/.test(key))
      throw new Error(`${keyPath} does not look like a single SSH public key.`);
    docker('exec', '-e', `KEY=${key}`, name, 'sh', '-c', authorize);
  }
  return {
    port: docker('port', name, '22/tcp').split(':').pop()!,
    hostKey: docker('exec', name, 'cat', '/etc/ssh/ssh_host_ed25519_key.pub')
  };
}

export const instanceLog = (name: string) =>
  spawnSync('docker', ['logs', name], { encoding: 'utf8' }).stderr;

export function removeInstance(name: string): void {
  for (const container of [name, sidecarOf(name)])
    if (inspect(container)) docker('rm', '-fv', container);
}

/** Starts Home Assistant, reusing a container of the same name and image. A public key adds SSH. */
export async function startInstance(name: string, keyPath?: string) {
  let existing = inspect(name);
  if (existing?.image !== image) {
    removeInstance(name);
    docker('create', '--name', name, '--publish', '127.0.0.1::8123', '--volume', '/config', image);
    docker('cp', `${root}scripts/ha/config/.`, `${name}:/config`);
    existing = undefined;
  }
  if (!existing?.running) docker('start', name);
  const ssh = await startSidecar(sidecarOf(name), keyPath);
  const url = new URL(`http://${docker('port', name, '8123/tcp')}`);
  const pending = await pendingSteps(url);
  return {
    url,
    ssh,
    /** Finishes onboarding when needed and returns a token that lasts 30 minutes. */
    signIn: () => {
      // The Docker ID is stable across restarts and needs no credentials file.
      const id = docker('inspect', '-f', '{{.Id}}', name);
      return signIn(url, createHash('sha256').update(id).digest('base64url'), pending);
    }
  };
}
