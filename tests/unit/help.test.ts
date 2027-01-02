import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, run } from '../../src/cli/app.ts';
import type { HactlContext } from '../../src/cli/context.ts';
import { errorMeanings } from '../../src/cli/diagnostics.ts';
import { writableKinds, syncKinds, syncKind } from '../../src/kinds/index.ts';
import { itemPath, validId } from '../../src/sync/workspace.ts';
import { tempDir } from '../temp-dir.ts';
import { hactl, setup } from './helpers.ts';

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
    assert.ok(
      target
        .createHelp()
        .visibleOptions(target)
        .every((option) => !option.short)
    );
    assert.doesNotMatch(output, /^  help \[command\]/m);
    check?.(output);
    if (path.length) {
      const syntax = output.split('Output and behaviour\n')[0] ?? '';
      const listed = [...syntax.matchAll(/^  (--[\w-]+)\s/gm)].map((match) => match[1]);
      const helper = target.createHelp();
      const expected = [...helper.visibleOptions(target), ...helper.visibleGlobalOptions(target)];
      assert.deepEqual(listed.sort(), expected.map((option) => option.long).sort());
      assert.equal(new Set(listed).size, listed.length);
      const authored = target.createHelp().commandDescription(target).split('Examples\n')[1];
      const rendered = output.split('Examples\n')[1]?.split('\n\n')[0];
      assert.ok(authored);
      assert.equal(rendered, authored);
      assert.doesNotMatch(rendered, /<[^ ]+>/);
      assert.ok(output.indexOf('Options:') > output.indexOf('Examples\n'));
      assert.ok(output.indexOf('Output and behaviour\n') > output.indexOf('Options:'));
    }
    for (const line of output.split('\n')) assert.ok(line.length <= 80, line);
    if (target.commands.length) {
      if (!['apply', 'delete', 'sync pull'].includes(path.join(' ')))
        assert.equal(await offline(path), output);
      if (path.length) {
        const lines = output.split('\n');
        const index = lines.findIndex((line) => line.startsWith('Commands ('));
        assert.ok(index >= 0 && index < 24, path.join(' '));
        const rows = lines
          .slice(index + 1, lines.indexOf('', index + 1))
          .filter((line) => !line.startsWith('   '));
        for (const child of target.commands)
          assert.equal(
            rows.filter((line) => line.trim().split(/\s+/)[0] === child.name()).length,
            1,
            child.name()
          );
      }
    } else {
      const screen = output.split('\n').slice(0, 24).join('\n');
      assert.match(screen, /Usage: hactl /);
      assert.match(screen, /Examples\n  hactl /);
      if (target.options.some((o) => o.long === '--dry-run'))
        assert.match(screen, /Examples\n  hactl .*--dry-run/);
    }
    const examples = path.length
      ? output.split('Examples\n')[1]!.split('\n\n')[0]!.split('\n')
      : (output.match(/^  hactl context [^\n]+$/gm) ?? []);
    await Promise.all(examples.map(parseExample));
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
            const { name, write, singleton } = kind;

            assert.ok(text.includes(`hactl get ${name}`));
            if (singleton) assert.ok(text.includes(`apply ${name} --file`));
            else assert.ok(text.includes(`${write.exampleId} `));
            assert.equal(
              text.includes('--file'),
              path[0] === 'apply' && write.input.type !== 'dir'
            );
            assert.equal(text.includes('--dir'), path[0] === 'apply' && write.input.type === 'dir');
            assert.doesNotMatch(text, /--delete/);
            if (path[0] === 'delete') assert.ok(write.canDelete);
            if (path[0] === 'apply')
              assert.equal(
                text.includes('--allow-unknown-refs'),
                [
                  'automation',
                  'script',
                  'scene',
                  'dashboard',
                  'energy',
                  'area',
                  'device',
                  'entity'
                ].includes(name)
              );
            if (write.usesSsh) assert.match(text, /SSH/);
          }
        : undefined
    );
  }
}
checkPage(app({} as HactlContext), []);

test('retired and mixed switches fail offline with a canonical recovery path', async () => {
  const { run: invoke, ha } = await setup();
  const cases: [string, string, number?][] = [
    ['-h', 'hactl --help'],
    ['get -h', 'hactl get --help'],
    ['sync pull entity -h', 'hactl sync pull entity --help'],
    ['-v', 'hactl --version'],
    ['-H', 'hactl --errors'],
    ['--help-all', 'hactl --errors'],
    ['--errors restart', 'hactl --errors'],
    ['restart --errors', 'hactl --errors'],
    ['--version --errors', 'hactl --errors'],
    ['--help --errors', 'hactl --errors'],
    ['--version -h', 'hactl --help'],
    ['history sensor.temp --metric sum', 'hactl history --help'],
    ['apply automation evening --file --errors', 'hactl --errors'],
    ['get help entity', 'hactl get --help', 251],
    ['bogus', 'hactl --help', 251],
    ['get entity light.kitchen --bogus', 'hactl get entity --help'],
    ['get entities', 'hactl get --help', 251]
  ];
  await Promise.all(
    cases.map(async ([args, hint, status = 252]) => {
      const result = await invoke(args.split(' '));
      assert.equal(result.exitCode, status, args);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^usage_error:/);
      assert.ok(result.stderr.split('hint:')[1]?.includes(hint), result.stderr);
      if (args === 'get entities') assert.match(result.stderr, /Did you mean entity/);
    })
  );
  assert.deepEqual(ha.urls, []);
});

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
  const read = async (...path: string[]) =>
    (await offline([...path, '--help'])).replace(/\s+/g, ' ');
  const check = await read('check');
  for (const page of await Promise.all([read('apply'), read('sync', 'push')]))
    assert.ok(page.includes('{path, target: {kind, id}}'));
  assert.match(
    await read('history'),
    /Usage: .*--period <period>.*hactl history <id\.\.\.> --summary .*State changes \(default\):.*Statistics .*Metrics .*Time window:.*Output:/
  );
  assert.match(
    await read('watch'),
    /Usage: .*hactl watch --event .*Events:.*State selectors:.*Stop conditions:/
  );
  assert.match(
    await read('related'),
    /Usage: .*--references hactl related <kind> <id> --workspace/
  );
  assert.match(await read('get', 'entity'), /Selection: .*--domain .*Output: .*--limit/);
  assert.match(
    await read('call'),
    /Targets: .*--entity .*Service input: .*--data .*Preview or response:/
  );
  for (const page of await Promise.all([
    read('apply'),
    read('apply', 'entity'),
    read('sync', 'push')
  ]))
    assert.match(page, /Preview: --dry-run .*--references .*Write overrides: --allow-unknown-refs/);
  assert.match(
    await read('related'),
    /both entity and statistic lookups.*possible consumers.*literal references only/
  );
  assert.match(await read('get', 'statistic'), /both lookups.*Recorder series remains/);
  for (const page of await Promise.all([
    read('delete', 'helper'),
    read('apply', 'entity'),
    read('sync', 'push')
  ])) {
    assert.match(page, /--dry-run --references.*impact.*targets.*coverage.*admin.*SSH.*advisory/);
  }
  assert.doesNotMatch(await read('apply', 'script'), /--references/);
  assert.match(await read('sync', 'push'), /Unselected consumers use their deployed versions/);
  assert.match(
    await read('sync', 'push'),
    /deferred .*entity_registration.*fresh HA data.*remain applied and locked/
  );
  assert.match(check, /entity_registration.*exact ID after creation/);
  for (const command of ['homeassistant.reload_all', 'automation.reload', 'homeassistant.restart'])
    assert.ok(check.includes(command), command);
  const ctx = await read('context');
  const get = await read('get');
  assert.match(get, /integration \[id\] yes no no yes/);
  assert.match(get, /component \[domain\].*needs SSH/);
  assert.match(ctx, /HACTL_CONTEXT.*nearest \.hactl\.json.*global config\.json/i);
  assert.match(ctx, /--install docker --container/);
  assert.match(ctx, /manually add "mode":"read-only".*every profile/);
  const set = await read('context', 'set');
  assert.match(set, /--no-ssh/);
  assert.match(set, /context login home.*context use home.*context verify/);
  assert.match(await read('context', 'login'), /HACTL_CONTEXT.*HACTL_TOKEN/);
  assert.match(
    await read('context', 'list'),
    /"auth".*"oauth".*"token".*"env".*"missing".*"unknown".*context verify/
  );
  assert.match(await read('get', 'integration'), /entry ID.*domain.*hactl related integration/);
  assert.match(await read('get', 'integration'), /reload_config_entry.*entry_id/);
  assert.match(await read('get', 'device'), /domains.*hactl get integration --domain/);
  assert.match(
    await read('get', 'media'),
    /expandable.*playable.*hactl download <id>.*can be wrong.*only offer a stream/
  );
  assert.match(await read('get', 'entity'), /hactl download <entity-id>/);
  const saving = await read('download');
  assert.match(saving, /private spaces/);
  assert.match(
    saving,
    /placeholder without an error.*does not judge.*recording from hactl get media/
  );
  assert.match(saving, /camera\.snapshot.*media-source:\/\/media_source\/local\/door\.jpg/);
  assert.match(saving, /never replaced.*incomplete until.*without your HA token/);
  assert.match(await read('search'), /default 20/);
  assert.match(await read('search'), /--workspace instead of --references/);
  assert.match(await read('apply', 'entity'), /Omitted fields are cleared.*get entity .*--config/);
  assert.match(await read('sync', 'pull', 'entity'), /omitted fields are cleared/);
  assert.match(await read('sync', 'pull', 'component'), /SSH.*omitted files/);
  assert.match(await read('sync'), /device ID.*one HA instance.*sync pull removes the file/);
  const device = await hactl(['apply', 'device', 'example'], { home: await tempDir() });
  assert.match(device.stderr, /requires --file/);
  assert.doesNotMatch(device.stderr, /--delete/);
  assert.match(
    await read('get', 'automation'),
    /without a config ID.*hactl apply automation.*hactl traces/
  );
  assert.match(await read('get', 'entity'), /registry-only.*--label.*areaFrom/);
  assert.match(await read('restart'), /admin token.*No --dry-run.*Examples/);
  assert.match(await read('call'), /--dry-run.*--response.*changed states/);
  assert.match(await read('template'), /stdin.*text.*JSON/);
  assert.match(await read('upgrade'), /standalone binary/);
  assert.match(await read('history'), /--since.*--until.*per entity|per entity.*--since.*--until/);
  assert.match(await read('logbook'), /--since.*--until/);
  assert.match(await read('traces'), /last --summary.*--event-context/);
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
    ['Manage locally', ['context', 'download', 'sync pull', 'sync forget']]
  ] as const) {
    const group = groups.find((block) => block.startsWith(label)) ?? '';
    for (const command of commands)
      assert.ok(group.includes(`  ${command} `), `${command} belongs in ${label}`);
  }
  const intro = stdout.split('\n').slice(0, 24).join('\n');
  assert.match(
    intro,
    /hactl context set home --url \S+ --mode read-only\n  hactl context login home\n  hactl overview/
  );
  assert.match(intro, /hactl context verify/);
  for (const key of [
    '--errors',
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
  const navigation = stdout.split('\n').filter((line) => /^  [a-z]+(?: [a-z]+)?  +/.test(line));
  const root = app({} as HactlContext);
  for (const command of root.commands) {
    const paths =
      command.name() === 'sync'
        ? command.commands.map((c) => `sync ${c.name()}`)
        : [command.name()];
    for (const path of paths)
      assert.equal(navigation.filter((line) => line.startsWith(`  ${path}  `)).length, 1, path);
  }
  assert.match(stdout, /flow available .*handlers/);
  for (const pair of [
    /history .*statistics/,
    /check .*references/,
    /related .*references/,
    /search .*configuration/,
    /sync status .*unmanaged/
  ])
    assert.match(stdout, pair);
  assert.doesNotMatch(stdout, /Error codes|internal_error/);
  const extended = await offline(['--errors']);
  assert.match(extended, /^Error codes/);
  assert.doesNotMatch(extended, /Change Home Assistant/);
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
    'relative to the workspace',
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
  assert.match(overview, /unchanged changed fetches it skips it/);
  assert.match(overview, /changed changed leaves your file refuses: conflict/);
  assert.match(overview, /deleted file counts as a change: push deletes the item/);
  assert.match(overview, /without a lock entry is adopted if it matches/);
  assert.match(push, /changed only in HA are skipped.*Use --force where the files must win/);
  assert.match(push, /Missing files can cause deletions/);
  for (const page of [pull, push]) assert.match(page, /same: true means both ended up equal/);
  for (const page of [overview, push]) {
    assert.match(page, /hactl sync push --dry-run.*hactl sync push(?: |$)/);
  }
  assert.match(pull, /xargs hactl sync pull entity/);
  assert.match(await read('status'), /only if a user set something.*Integrations can suggest/);
  assert.match(push, /planned, checked and written as one batch/);
  assert.match(pull, /changes only this machine/);
  for (const fact of [
    'git diff',
    '"errors"',
    'validation',
    'floor, label, area, helper, script, scene, automation, device, entity, dashboard, energy, component'
  ])
    assert.ok(push.includes(fact), fact);
});

test('entity and device help explains disabled and hidden values', async () => {
  const read = async (...path: string[]) =>
    (await offline([...path, '--help'])).replace(/\s+/g, ' ');
  for (const kind of ['entity', 'device']) {
    // eslint-disable-next-line no-await-in-loop -- Two pages.
    const pages = await Promise.all([read('apply', kind), read('sync', 'pull', kind)]);
    for (const page of pages)
      assert.match(
        page,
        /false is the default, true is a user's choice and integration means.*Leaving one out means false.*cannot return an item/
      );
    assert.match(pages[0]!, /about 30 seconds later.*restartRequired: true means/);
  }
  assert.match(
    await read('apply', 'area'),
    /temperatureEntity and humidityEntity name the sensors/
  );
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
      const help = await offline([...args, '--help']);
      for (const fact of [
        `hactl get ${kind.name}`,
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
  await Promise.all(
    ['-h', '-v', '-H', '--errors'].map(async (literal) => {
      assert.match((await hactl(['search', '--', literal], { home })).stderr, /^no_context/);
    })
  );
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
