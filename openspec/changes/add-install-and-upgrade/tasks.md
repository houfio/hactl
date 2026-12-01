# Tasks

## 1. Installer

- [x] 1.1 Write `install.sh`: platform mapping, `HACTL_VERSION` and `HACTL_INSTALL_DIR`, release lookup and digest parsing, download to a temp file in the install dir, digest check, `--version` check, rename, PATH note, `libatomic1` hint; verify with `sh -n` and a run against a stub `curl` for the latest, pinned, unknown-version, unsupported-platform, interrupted-download, digest-mismatch, missing-digest and API-failure scenarios, with the parsing checked against a captured API response
- [ ] 1.2 Run the script against the real latest release on this machine and verify `hactl --version` prints the release version

## 2. Upgrade command

- [x] 2.1 Add `not_a_binary`, `upgrade_not_writable` and `download_failed` to `src/errors.ts`, and verify the error-class tests cover them
- [x] 2.2 Implement release lookup (latest or tag, asset by platform and arch, `digest`) with `context.fetch`, and verify with a fake `fetch` the latest, specific, unknown-version (`not_found`) and offline (`unreachable`) scenarios
- [x] 2.3 Implement download, digest check, `--version` check and atomic rename, and verify digest mismatch, wrong inner version, interrupted download and no leftover temp file in a unit test using a temp folder
- [x] 2.4 Add `hactl upgrade [version]` (version parsing, `isSea()` and writability guards, same-version no-op, JSON output) and register it in `src/app.ts`; verify the From source, System folder and Already there scenarios

## 3. Docs

- [x] 3.1 Replace the README install section with the one-liner (pinned version and install dir noted) and `hactl upgrade`, add the three error codes, and verify `npm test` (the README tests) passes
- [x] 3.2 Run `npm run check`
