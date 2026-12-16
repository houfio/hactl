import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, run } from '../src/cli/app.ts';
import type { HactlContext } from '../src/cli/context.ts';
import { errorMeanings } from '../src/cli/diagnostics.ts';
import { writableKinds, syncKinds, syncKind } from '../src/kinds/index.ts';
import { itemPath, validId } from '../src/sync/workspace.ts';
import { hactl, tempDir } from './helpers.ts';

type Target = ReturnType<typeof app>['commands'][number];

async function offline(args: string[], inert = false) {
  let stdout = '',
    stderr = '';
  const process: HactlContext['process'] = {
    stdout: {
      write: (text) => {
        stdout += text;
      }
    },
    stderr: {
      write: (text) => {
        stderr += text;
      }
    },
    scrubToken: () => assert.fail('unexpected authentication')
  };
  const context = new Proxy({ process } as HactlContext, {
    get(target, key) {
      if (key === 'locale') return undefined;
      assert.equal(key, 'process', `unexpected dependency ${String(key)}`);
      return target.process;
    }
  });
  const root = app(context);
  if (inert) {
    function neutralize(t: Target) {
      t.action(() => {});
      t.commands.forEach(neutralize);
    }
    neutralize(root);
  }
  const exitCode = await run(args, context, root);
  assert.equal(exitCode, 0, `${args.join(' ')}: ${stderr}`);
  assert.equal(stderr, '');
  return stdout;
}

async function parseExample(line: string) {
  // Examples use simple quoted words, never shell execution or expansion.
  const words =
    (line.split(' < ')[0] ?? '')
      .match(/"[^"]*"|'[^']*'|\S+/g)
      ?.map((w) => w.replace(/^(['"])(.*)\1$/, '$2')) ?? [];
  assert.equal(words.shift(), 'hactl');
  await offline(words, true);
}

function checkPage(target: Target, path: string[], check?: (text: string) => void) {
  test(`offline help: hactl ${path.join(' ')}`, async () => {
    const output = await offline([...path, '--help']);
    check?.(output);
    for (const line of output.split('\n')) assert.ok(line.length <= 80, line);
    if (target.commands.length) {
      if (!['apply', 'delete', 'sync pull'].includes(path.join(' ')))
        assert.equal(await offline(path), output);
      for (const child of target.commands) assert.ok(output.includes(child.name()), child.name());
    } else {
      const screen = output.split('\n').slice(0, 24).join('\n');
      assert.match(screen, /Usage: hactl /);
      assert.match(screen, /Examples\n  hactl /);
      if (target.options.some((o) => o.long === '--dry-run'))
        assert.match(screen, /Examples\n  hactl .*--dry-run/);
    }
    const examples = output.match(/^  hactl [^\n]+$/gm) ?? [];
    await Promise.all(examples.filter((line) => !line.trim().includes('  ')).map(parseExample));
  });
  for (const child of target.commands) {
    const kind = ['apply', 'delete'].includes(path.join(' '))
      ? writableKinds.find((k) => k.name === child.name())
      : undefined;
    checkPage(
      child,
      [...path, child.name()],
      kind
        ? (text) => {
            const { plural, name, write, singleton } = kind;

            assert.ok(text.includes(`hactl get ${plural}`));
            if (singleton) assert.ok(text.includes(`apply ${name} --file`));
            else assert.ok(text.includes(`${write.exampleId} `));
            assert.equal(
              text.includes('--file'),
              path[0] === 'apply' && write.input.type !== 'dir'
            );
            assert.equal(text.includes('--dir'), path[0] === 'apply' && write.input.type === 'dir');
            assert.doesNotMatch(text, /--delete/);
            if (path[0] === 'delete') assert.ok(write.canDelete);
            if (write.usesSsh) assert.match(text, /SSH/);
          }
        : undefined
    );
  }
}
checkPage(app({} as HactlContext), []);

test('write commands expose exactly the kinds supporting each operation', () => {
  const root = app({} as HactlContext);
  for (const verb of ['apply', 'delete']) {
    const routes = root.commands.find((c) => c.name() === verb)?.commands.map((c) => c.name());
    assert.deepEqual(
      routes,
      writableKinds
        .filter(({ write }) => (verb === 'delete' ? write.canDelete : write.input.type !== 'none'))
        .map((kind) => kind.name)
    );
  }
});

test('help explains the choices between related workflows', async () => {
  const read = async (...path: string[]) => (await offline([...path, '-h'])).replace(/\s+/g, ' ');
  const check = await read('check');
  for (const command of ['homeassistant.reload_all', 'automation.reload', 'homeassistant.restart'])
    assert.ok(check.includes(command), command);
  assert.equal(
    await offline(['apply', 'entity', '-h']),
    await offline(['apply', 'entity', '--help'])
  );
  const ctx = await read('ctx');
  assert.match(ctx, /HACTL_CONTEXT.*nearest \.hactl\.json.*global config\.json/i);
  assert.match(ctx, /--install docker --container/);
  const set = await read('ctx', 'set');
  assert.match(set, /--no-ssh/);
  assert.match(set, /ctx token-set home.*ctx use home.*ctx verify/);
  assert.match(await read('ctx', 'token-set'), /HACTL_CONTEXT.*HACTL_TOKEN/);
  assert.match(await read('get', 'integrations'), /entry ID.*domain.*hactl related integration/);
  assert.match(await read('get', 'devices'), /domains.*hactl get integrations --domain/);
  assert.match(await read('search'), /default 20/);
  assert.match(
    await read('apply', 'entity'),
    /Omitted fields are cleared.*get entities .*--config/
  );
  assert.match(await read('sync', 'pull', 'entity'), /omitted fields are cleared/);
  assert.match(await read('sync', 'pull', 'component'), /SSH.*omitted files/);
  const device = await hactl(['apply', 'device', 'example'], { home: await tempDir() });
  assert.match(device.stderr, /requires --file/);
  assert.doesNotMatch(device.stderr, /--delete/);
  assert.match(
    await read('get', 'automations'),
    /without a config ID.*hactl apply automation.*hactl traces/
  );
  assert.match(await read('get', 'entities'), /registry-only.*--label.*areaFrom/);
  assert.match(await read('restart'), /admin token.*No --dry-run.*Examples/);
  assert.match(await read('call'), /--dry-run.*--response.*changed states/);
  assert.match(await read('template'), /stdin.*text.*JSON/);
  assert.match(await read('upgrade'), /standalone binary/);
  assert.match(await read('history'), /--since.*--until.*per entity|per entity.*--since.*--until/);
  assert.match(await read('logbook'), /--since.*--until/);
  assert.match(await read('traces'), /last --summary.*--context/);
  assert.match(await read('watch'), /Ctrl\+C.*--count.*--timeout/);
  assert.match(await read('logs'), /Supervisor.*--lines.*plain text.*--follow/);
  assert.match(await read('sync', 'push'), /omitted fields are cleared.*rename.*completed count/i);
});

test('short root help points to the complete offline error reference', async () => {
  const stdout = await offline(['--help']);
  const groups = stdout.split('\n\n');
  for (const [label, commands] of [
    ['Explore (read only)', ['overview', 'search', 'sync status']],
    ['Troubleshoot (read only)', ['watch']],
    ['Change Home Assistant', ['call', 'restart', 'apply', 'delete', 'sync push']],
    ['Manage locally', ['ctx', 'sync pull', 'sync forget']]
  ] as const) {
    const group = groups.find((block) => block.startsWith(label)) ?? '';
    for (const command of commands)
      assert.ok(group.includes(`  ${command} `), `${command} belongs in ${label}`);
  }
  assert.match(stdout.split('\n').slice(0, 24).join('\n'), /hactl ctx verify/);
  for (const key of [
    '--help-all',
    '--version',
    'logs',
    'template',
    '--dry-run',
    'HACTL_CONTEXT',
    'HACTL_TOKEN',
    'NDJSON',
    '251',
    '252',
    'redacted'
  ])
    assert.ok(stdout.includes(key), key);
  assert.ok(stdout.trimEnd().split('\n').length <= 48);
  assert.doesNotMatch(stdout, /Error codes|internal_error/);
  const extended = await offline(['--help-all']);
  assert.equal(extended, await offline(['-H']));
  assert.ok(extended.indexOf('Change Home Assistant') < extended.indexOf('Error codes'));
  for (const line of extended.split('\n')) assert.ok(line.length <= 80, line);
  for (const [code, meaning] of Object.entries(errorMeanings)) {
    assert.ok(extended.replace(/\s+/g, ' ').includes(`${code} ${meaning}`), code);
  }
});

test('sync help explains workspace risks and shows previews before writes', async () => {
  const read = async (...path: string[]) =>
    (await offline(['sync', ...path, '--help'])).replace(/\s+/g, ' ');
  const [overview, pull, push] = await Promise.all([read(), read('pull'), read('push')]);
  for (const page of [overview, pull, push]) {
    for (const fact of ['hactl-lock.json', '!secret', 'webhook', '.hactl.json'])
      assert.ok(page.includes(fact), fact);
  }
  for (const fact of [
    '{"workspace":"ha"}',
    'nearest file',
    'workspace-relative',
    'omitting workspace',
    'automations/<id>.yaml',
    'custom_components/<domain>',
    'sha256',
    'conflict',
    '--force',
    'never invokes Git'
  ])
    assert.ok(overview.includes(fact), fact);
  for (const page of [pull, push]) assert.match(page, /hactl sync --help/);
  for (const page of [overview, push]) {
    assert.match(page, /unlocked file can take ownership/);
    assert.match(page, /missing locked file can delete/);
    assert.match(page, /hactl sync push --dry-run.*hactl sync push(?: |$)/);
  }
  assert.match(pull, /changes only this machine/);
  for (const fact of [
    'git diff',
    '"errors"',
    'validation',
    'floors, labels, areas, helpers, scripts, scenes, automations, devices, entities, dashboards, energy, components'
  ])
    assert.ok(push.includes(fact), fact);
});

test('pull help follows the workspace contract and fails offline for unsupported kinds', async () => {
  const general = await offline(['sync', 'pull', '--help']);
  assert.match(general, /hactl sync pull <kind> --help/);
  assert.equal(await offline(['sync', 'pull', '--force', '--help']), general);
  await Promise.all(
    syncKinds.map(async (name) => {
      const kind = syncKind(name);
      const id = kind.write.exampleId;
      assert.ok(validId(kind, id));
      assert.ok(general.includes(name));
      const args = ['sync', 'pull', name];
      const help = await offline([...args, '-h']);
      assert.equal(help, await offline([...args, '--help']));
      for (const fact of [
        `hactl get ${kind.plural}`,
        itemPath(name, id),
        'hactl-lock.json',
        '--force',
        'conflict',
        '--dry-run'
      ])
        assert.ok(help.includes(fact), fact);
      const text = help.replace(/\s+/g, ' ');
      if (kind.sync.keep) assert.match(text, /missing locked file blocks push/);
      if (kind.singleton) assert.ok(text.includes(`sync forget ${name}`));
      if (kind.sync.tracking) assert.match(text, /registry.*rename/);
      if (kind.sync.fileInput) assert.match(text, /omitted fields are cleared/);
      if (kind.write.input.type === 'source') {
        assert.match(text, /SSH.*exact UTF-8 source.*line endings/i);
      } else if (kind.write.input.type === 'dir') {
        assert.match(text, /SSH.*mirror.*omitted files/i);
        assert.doesNotMatch(text, /YAML|\.yaml/);
      }
    })
  );
  const home = await tempDir();
  await Promise.all(
    ['service', 'integration', 'missing'].map(async (name) => {
      const result = await hactl(['sync', 'pull', name, '--help'], { home });
      assert.equal(result.stdout, '');
      assert.equal(result.exitCode, 252);
      assert.match(result.stderr, /^usage_error: .*\nhint: See hactl sync pull --help/);
      assert.ok(result.stderr.includes(name));
    })
  );
});

test('help respects escaped arguments and does not mistake a flag value for a kind', async () => {
  const home = await tempDir();
  const arg = await hactl(['search', '--', '--help'], { home });
  assert.match(arg.stderr, /^no_context/);
  const file = await hactl(['apply', '--file', 'entity', '--help'], { home });
  assert.match(file.stdout, /Usage: hactl apply <kind>/);
  for (const result of await Promise.all(
    ['service', 'imaginary'].map((kind) => hactl(['apply', kind, '--help'], { home }))
  )) {
    assert.equal(result.exitCode, 252);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^usage_error: .*\nhint: See hactl apply --help/);
  }
});
