# Tasks

## 1. Explicit profile mode

- [x] 1.1 Require `mode` in stored contexts and `--mode` on creation, preserve omitted values on update and expose mode in entries. Update fixtures and test both modes, missing and invalid values, unchanged invalid files and mode-only updates.
- [x] 1.2 Update root and context help, the README quickstart and any setup scripts. Verify example invocations include mode, help fits the CLI layout and manual recovery is discoverable without loading a valid profile.

## 2. Enforce remote effects

- [x] 2.1 Require operation intent at active context resolution, including implicit HTTP resolution. Classify all callers per the CLI delta. Verify with `npm run typecheck` and tests for project, global and environment selection, including an environment token and refusal before credential lookup.
- [x] 2.2 Add `read_only` to diagnostics and `--errors`, and explain effects and limits in help. Test refusal status, empty stdout, context name and safe recovery hint.
- [x] 2.3 Exercise live apply/delete, forced push, call, restart, package initialization and all stateful flows with fake transports. Assert no remote traffic, unchanged sync lock and no stale workspace guard on refusal.
- [x] 2.4 Verify supported dry runs, flow discovery, template rendering, SSH reads, local sync changes and context management still work in read-only mode. Check read-write paths retain HA permission errors.

## 3. Integration checks

- [x] 3.1 Run `npm run check` and `openspec validate read-only-contexts --strict`; resolve failures.
- [x] 3.2 Use isolated profiles against a disposable Home Assistant instance. Preview a reversible change, verify refusal and unchanged live state, then switch mode, apply, verify and restore the prior state. Confirm inspection works on HAOS and Container without changing existing profiles.
