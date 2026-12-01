# Tasks

## 1. Shared groundwork

- [ ] 1.1 Move `findOnPath` and `runTool` from `src/keychain/run.ts` to `src/run.ts`, update the keychain imports, and verify the existing keychain tests still pass
- [ ] 1.2 Add the error classes `unreachable`, `unauthorized`, `ha_error`, `ssh_not_configured`, `ssh_failed`, `install_mismatch`, `container_not_running` and `config_dir_missing` to `src/errors.ts`, and verify a unit test per class checks its code and output shape
- [ ] 1.3 Make `ssh` optional on both install types with no `haos` default, drop the `docker contexts require --ssh` check from `ctx set`, and update the README's defaults line; verify the updated `haos defaults` and new `docker without SSH` scenarios, and that `ctx describe` omits `ssh` when unset
- [ ] 1.4 Split `resolveActiveContext` into choosing a name and resolving a name to `{ context, token }`, and verify the existing active-context tests pass plus a test for resolving a named context with a missing token (`token_missing`)
- [ ] 1.5 Add `fetch` and `ssh` to `HactlContext`, wire the real ones in `buildProcessContext`, and add recording fakes to `tests/helpers.ts`; verify `npm run typecheck` passes

## 2. HTTP client

- [ ] 2.1 Implement the request function (URL joining that keeps a base path, bearer header, 10-second timeout, `redirect: 'error'`) and verify with a fake `fetch` that the token appears only in the `Authorization` header and a trailing slash in `url` is handled
- [ ] 2.2 Map failures to `unreachable`, `unauthorized` and `ha_error`, and verify the timeout, DNS error, redirect, 401, 500 and non-HA-body scenarios from the `connections` spec
- [ ] 2.3 Add the `/api/config` arktype schema (`version`, `state`, `components`, unknown fields allowed), and verify it accepts a real HA response fixture and rejects a body without `version`

## 3. SSH runner

- [ ] 3.1 Implement the runner (`ssh -o BatchMode=yes -o ConnectTimeout=10 -- <target> <command>`) with single-quote escaping for remote arguments, and verify the argument list and quoting of a folder containing a space and a `'` in a unit test
- [ ] 3.2 Add the helper that returns a context's SSH target or fails with `ssh_not_configured`, and verify it fails before any SSH call for a context without `ssh`
- [ ] 3.3 Map exit code 255 to `ssh_failed` with a host-key hint or a key-login hint depending on stderr, and a missing `ssh` binary to `ssh_failed`; verify each case, and that other exit codes are returned to the caller
- [ ] 3.4 Run the real runner against a stub `ssh` script on `PATH` in one end-to-end test, and verify the stub receives the expected arguments

## 4. `hactl ctx verify`

- [ ] 4.1 Add the `verify` command with an optional name and `--context`, failing with `usage_error` when both are given; verify the active, named and name-plus-flag scenarios, and that `token_missing` makes no request or SSH call
- [ ] 4.2 Implement the HTTP checks and install detection, and verify that `unauthorized` makes no SSH call and both `install_mismatch` directions fail with the right hint
- [ ] 4.3 Implement the SSH checks (`docker inspect` on `docker`, then a readable `.HA_VERSION`), and verify the no-SSH-target, container-stopped and wrong-config-folder scenarios
- [ ] 4.4 Print the verified setup as JSON on success, and verify the `haos`, `docker` and HTTP-only outputs contain the specified fields and no token
- [ ] 4.5 Add `hactl ctx verify` to the README's command table and the new codes to its error table, extend the README test to check every error code is documented, and verify `npm run check` passes

## Workflow follow-up

- Run `hactl ctx verify` against a real `haos` and a real `docker` context before archiving.
- Archive the change after review.
