# Tasks

## 1. Project setup

- [ ] 1.1 Create `package.json` (ESM, Node >= 24, `bin: { "hactl": "dist/cli.js" }`, dependencies `arktype` and `@stricli/core`, dev dependencies `typescript` and `@types/node`) and verify `npm install` succeeds
- [ ] 1.2 Add a strict `tsconfig.json` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, NodeNext modules) emitting `dist/`, and verify `npx tsc --noEmit` passes
- [ ] 1.3 Add scripts `typecheck`, `test` (`node --test "tests/**/*.test.ts"`), `build` and `check`, and verify `npm run check` passes with one placeholder test
- [ ] 1.4 Set up the stricli application in `src/cli.ts`: the `hactl` → `ctx` / `config` route maps, `scanner.caseStyle: "allow-kebab-for-camel"`, and an injected context type carrying `process` (stdout, stderr, stdin, env, cwd) and the keychain backend; verify `hactl --help` lists both route maps in a test run against a fake context

## 2. Errors

- [ ] 2.1 Implement tagged error classes with a stable `code` and `hint` (`config_error`, `context_not_found`, `no_context`, `token_missing`, `keychain_unavailable`, `usage_error`), and verify a unit test per class
- [ ] 2.2 Print hactl errors as code, message and hint on stderr with a non-zero exit and empty stdout, and prefix stricli's parse errors with `usage_error` through its message hooks; verify an unknown flag and a thrown `context_not_found` both produce this shape
- [ ] 2.3 Implement a branded `Secret` type whose `toString`, `toJSON` and `util.inspect` return `<redacted>`, and verify all three with unit tests

## 3. Config folder and contexts file

- [ ] 3.1 Resolve the config folder from `XDG_CONFIG_HOME` or `~/.config/hactl`, and verify both cases
- [ ] 3.2 Implement an atomic JSON writer (temp file plus rename) that creates the folder with mode 0700 and files with mode 0600, and verify modes and content in a temp-dir test
- [ ] 3.3 Define the context schema in arktype (name pattern, union on `install`, `docker` requires `ssh`, `container` only on `docker`, unknown keys rejected, unique names) and verify valid and invalid fixtures
- [ ] 3.4 Apply defaults after parsing (haos `ssh` = `root@<host of url>`, `configDir` per install type, docker `container` = `homeassistant`), and verify both default scenarios
- [ ] 3.5 Load `contexts.json` (missing = no contexts; invalid = `config_error` naming file and field, file untouched), and verify all cases in temp-dir tests

## 4. Settings layers

- [ ] 4.1 Define the shared settings schema in arktype (currently only `context`, unknown keys rejected) and the env mapping (`context` → `HACTL_CONTEXT`, empty = unset), and verify unknown keys and wrong types fail with `config_error` naming file and key
- [ ] 4.2 Find the nearest `.hactl.json` searching upward to the filesystem root, and verify the parent-folder, no-stacking and none-found cases
- [ ] 4.3 Implement the pure resolution function (flag > env > project > global > default, per key, with source and path), and verify each layer scenario without touching the filesystem
- [ ] 4.4 Add the shared `--context` flag definition and `hactl config view`, and verify the inside-a-project, unset and flag-does-not-persist scenarios
- [ ] 4.5 Document the config folder, `.hactl.json`, the layer order and the trust rule in `README.md`, and verify the example `.hactl.json` passes the schema test

## 5. Keychain

- [ ] 5.1 Define the keychain interface (`get`, `set`, `delete`) chosen by platform, failing with `keychain_unavailable` on other platforms or when the tool is not on `PATH`; verify with an empty `PATH`
- [ ] 5.2 Implement the macOS backend (`set` through `security -i` on stdin after a strict token character check; `find-generic-password -w`; `delete-generic-password`), and verify against a fake `security` script that the token never appears in its arguments
- [ ] 5.3 Implement the Linux backend (`secret-tool store` with the token on stdin; `lookup`; `clear`), and verify against a fake `secret-tool` script
- [ ] 5.4 Verify manually on a Mac that set, get and delete work through `/usr/bin/security` without an access dialog

## 6. `ctx` commands

- [ ] 6.1 Implement `ctx set <name>` (create needs `--url` and `--install`, update merges given fields, validated before writing, never switches), and verify the create, partial-update and invalid-input scenarios
- [ ] 6.2 Implement `ctx list` as the default of `ctx`, printing contexts as JSON with the active one marked; its single optional positional fails with `usage_error` suggesting `hactl ctx use <word>`. Verify the active-marker and bare-name scenarios
- [ ] 6.3 Implement `ctx describe <name>` with resolved fields and `token: set|missing`, and verify both states plus `context_not_found`
- [ ] 6.4 Implement `ctx use <name>` writing the global `context`, warning on stderr when a higher layer overrides it; verify the switch, overridden, subcommand-named and unknown-name scenarios, and that `.hactl.json` is untouched
- [ ] 6.5 Implement `ctx current` with source and path, and `no_context` with a suggestion and the defined names; verify both scenarios
- [ ] 6.6 Implement `ctx delete <name>` removing the context, its token and a matching global selection, and verify with the fake keychain
- [ ] 6.7 Implement `ctx token-set <name>` (hidden prompt on a TTY, else stdin; trailing newline trimmed; empty input rejected; hidden `--token` flag that always fails with `usage_error`), and verify the stdin, empty, flag and no-keychain scenarios
- [ ] 6.8 Document the `ctx` commands and the agent flow (agent runs `ctx set`, user runs `ctx token-set`) in `README.md`, and verify each documented command matches the tests

## 7. Active context for HA commands

- [ ] 7.1 Implement one function that returns the active context and its token for HA commands, failing with `context_not_found` (naming the selection source), `no_context` or `token_missing` before any network or SSH call; verify each case with a stub transport

## 8. Integration check

- [ ] 8.1 Run an end-to-end test in a temp `XDG_CONFIG_HOME` with a fake keychain: `ctx set` → `ctx token-set` → `ctx` → project file override → `config view` → `ctx use` → `ctx delete`; verify the token never appears in stdout, stderr or any written file, and that `npm run check` passes

## Workflow follow-up

- Archive the change once implemented and reviewed, which creates the `contexts` and `config` main specs.
