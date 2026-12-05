import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { SshFailedError, SshNotConfiguredError } from '../src/errors.ts';
import { createSshRunner, requireSshTarget, runRemote, shellQuote, sshArgs } from '../src/ssh.ts';
import { FakeSsh, fakeTool, tempDir } from './helpers.ts';

test('ssh runs non-interactively with a connect timeout, and -- before the target', () => {
  assert.deepEqual(sshArgs('lex@server', 'true'), [
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ConnectTimeout=10',
    '--',
    'lex@server',
    'true'
  ]);
});

test('shellQuote survives spaces and single quotes in a remote shell', async () => {
  const value = "/opt/my ha/it's config";
  const { stdout } = await promisify(execFile)('/bin/sh', ['-c', `printf %s ${shellQuote(value)}`]);
  assert.equal(stdout, value);
});

test('a context without ssh fails with ssh_not_configured', () => {
  assert.throws(
    () =>
      requireSshTarget({
        name: 'home-c',
        url: 'https://x',
        install: { type: 'docker', container: 'h' }
      }),
    (error: unknown) => {
      assert.ok(error instanceof SshNotConfiguredError);
      assert.match(error.hint ?? '', /hactl ctx set home-c --ssh <target>/);
      return true;
    }
  );
});

test('exit 255 with a host-key failure fails with ssh_failed and a host-key hint', async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({ code: 255, stderr: 'Host key verification failed.\n' });
  await assert.rejects(runRemote(ssh.run, 'lex@server', 'true'), (error: unknown) => {
    assert.ok(error instanceof SshFailedError);
    assert.match(error.message, /lex@server.*Host key verification failed/);
    assert.match(
      error.hint ?? '',
      /^Verify the host key and accept it with `ssh lex@server` first/
    );
    return true;
  });
});

test('exit 255 for a login failure fails with ssh_failed and a key-login hint', async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({
    code: 255,
    stderr: 'lex@server: Permission denied (publickey,password).\n'
  });
  await assert.rejects(runRemote(ssh.run, 'lex@server', 'true'), (error: unknown) => {
    assert.ok(error instanceof SshFailedError);
    assert.match(error.hint ?? '', /key-based login/);
    return true;
  });
});

test("other exit codes are the remote command's and come back to the caller", async () => {
  const ssh = new FakeSsh();
  ssh.respond = () => ({ code: 1, stderr: 'nope' });
  assert.deepEqual(await runRemote(ssh.run, 'lex@server', 'false'), {
    code: 1,
    stdout: '',
    stderr: 'nope'
  });
});

test('a missing ssh binary fails with ssh_failed', async () => {
  const run = createSshRunner({ PATH: await tempDir() });
  await assert.rejects(run('lex@server', 'true'), (error: unknown) => {
    assert.ok(error instanceof SshFailedError);
    assert.match(error.message, /lex@server.*`ssh` was not found/);
    return true;
  });
});

test('the real runner passes the expected arguments to ssh', async () => {
  const log = join(await tempDir(), 'args');
  const folder = await fakeTool(
    'ssh',
    `for a in "$@"; do printf '%s\\n' "$a" >> '${log}'; done\necho remote-out\nexit 3\n`
  );
  const result = await createSshRunner({ PATH: folder })('lex@server', "cat '/config/.HA_VERSION'");
  assert.deepEqual(result, { code: 3, stdout: 'remote-out\n', stderr: '' });
  assert.deepEqual((await readFile(log, 'utf8')).trimEnd().split('\n'), [
    ...sshArgs('lex@server', "cat '/config/.HA_VERSION'")
  ]);
});

test('a child process does not inherit HACTL_TOKEN', async () => {
  const log = join(await tempDir(), 'env');
  const folder = await fakeTool('ssh', `env > '${log}'\nexit 0\n`);
  await createSshRunner({ PATH: folder, HACTL_TOKEN: 'env-secret' })('lex@server', 'true');
  assert.equal((await readFile(log, 'utf8')).includes('HACTL_TOKEN'), false);
});

test("ssh's own error text is redacted", async () => {
  const ssh = async () => ({ code: 255, stdout: '', stderr: 'denied password=hunter2\n' });
  await assert.rejects(runRemote(ssh, 'host', 'true'), /denied password=REDACTED/);
});
