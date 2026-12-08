# Tasks

## 1. Diagnostics in the bundle

- [x] 1.1 Add `--diagnostics` to `diagnose`, reading `diagnostics/list` and the config entry or device endpoints, keeping `data` and `issues`, and applying shared redaction. Test integration and device targets, several config entries, an entity target refused before connecting, unsupported integrations and refused reads in `unavailable`, and no reads without the flag. Document the flag, the output and its size in the `diagnose` help.

## 2. Verification

- [x] 2.1 Read two integrations' diagnostics, one device's diagnostics and an integration without diagnostics on the local test instance. Run `npm run check` and `openspec validate add-integration-diagnostics --strict`.

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
