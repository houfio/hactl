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

/** Facts that prevent data loss or a wrong target. All other wording is free to change. */
const safetyFacts: readonly [page: string, fact: RegExp][] = [
  ['apply', /No automatic backup/],
  ['apply entity', /Omitted fields are cleared/],
  ['apply entity', /Leaving one out means false/],
  ['apply device', /Leaving one out means false/],
  ['delete', /without confirmation or backup/],
  ['restart', /No --dry-run/],
  ['context', /HACTL_CONTEXT.*nearest \.hactl\.json.*global config\.json/i],
  ['sync', /A workspace belongs to one context/],
  ['sync', /deleted file counts as a change: push deletes the item/],
  ['sync', /!secret.*webhook|webhook.*!secret/],
  ['sync pull', /!secret.*webhook|webhook.*!secret/],
  ['sync pull entity', /omitted fields are cleared/],
  ['sync pull component', /omitted files/],
  ['sync push', /omitted fields are cleared/i],
  ['sync push', /Missing files can cause deletions/]
];

for (const [page, fact] of safetyFacts)
  test(`hactl ${page} --help warns: ${fact.source}`, async () => {
    const text = await offline([...page.split(' '), '--help']);
    assert.match(text.replace(/\s+/g, ' '), fact);
  });

test('a write without input names the missing flag', async () => {
  const result = await hactl(['apply', 'device', 'example'], { home: await tempDir() });
  assert.match(result.stderr, /requires --file/);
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
  assert.doesNotMatch(stdout, /Error codes|internal_error/);
  const extended = await offline(['--errors']);
  assert.match(extended, /^Error codes/);
  assert.doesNotMatch(extended, /Change Home Assistant/);
  for (const line of extended.split('\n')) assert.ok(line.length <= 80, line);
  for (const [code, meaning] of Object.entries(errorMeanings)) {
    assert.ok(extended.replace(/\s+/g, ' ').includes(`${code} ${meaning}`), code);
  }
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
      if (kind.write.usesSsh) assert.match(help, /SSH/);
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
