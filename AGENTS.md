# Agent instructions

- Comment only what the code can't say: a non-obvious reason, an invariant, a workaround. Never restate a name or signature. Keep comments to one short line where possible.
- Ignore backwards compatibility: breaking changes are fine, and never migrate existing data or config files.
- Built-in `--help` is authoritative. Users and agents with only the installed binary must be able to discover operations, inputs, outputs, effects and safe recovery without a skill or external docs.
- Use long-form CLI options exclusively. Do not introduce shorthand flags or aliases.
- `apply` means "make the resource look like this document." Use the same complete managed state for apply and sync. Default or clear omitted optional fields, reject missing required fields and impossible changes, and preserve HA-owned state.
- Keep OpenSpec artifacts free of anyone's own setup: no real context names, devices or instance observations.
- Kind-specific logic lives only in `src/kinds/`, each kind declared with `defineKind`; engines (`get`, `apply`, `sync`, `search`, `related`, reference checks) stay kind-agnostic and get any new per-kind behaviour as a typed hook, never an `if (kind === …)`.
- Integrate changes properly instead of minimising the diff: restructure the code a change touches, remove what it makes obsolete (code, tests, help and spec text) and clean up temporary files and test data.
- No re-exports: import from the module that defines the symbol. Model variant-only fields as discriminated unions and narrow them instead of optional fields with `!`.

## Keep it simple

- Keep the README a concise introduction and quickstart, not a command reference. Put feature-specific examples, flags, output formats and operational details in built-in `--help`. New functionality normally needs no README changes.
- Keep the CLI small and coherent. Before adding a command or flag, consider extending, merging, renaming or replacing existing functionality. Prefer one canonical way to perform an operation. Add commands for distinct operations, not just new capabilities. Leave generic tasks to tools like Git and the shell.
- Organize specs around cohesive capabilities, not individual commands or resource kinds. Extend an existing capability unless the new behaviour has an independent responsibility.
- Give each observable rule one home in the specs. Reference shared rules, state exceptions explicitly and keep scenarios that clarify distinct outcomes. A refactor alone does not change requirements.
- Prefer local code. Extract a helper or module when it removes real duplication, protects an invariant or isolates an independent responsibility, not for symmetry or hypothetical reuse.
- A test is a unit test (`tests/unit`) unless only a real Home Assistant can prove it. Unit tests run in one process against fakes and own every edge case, error and help text. E2e tests (`tests/e2e`) run the built program against a fresh instance and own what HA accepts, stores and does, plus process behaviour such as signals. Test each outcome in one of them, not both.
- Test the structure of help (options, examples, width), not its wording. Only facts that prevent data loss or a wrong target belong in `safetyFacts`.
- Keep both suites fast: no real waiting in unit tests (`speedUp`), and one e2e scenario per contract with HA instead of one per option. Prefix e2e IDs with the file name, as all files share one instance.
- Before finishing, run `npm run check`, and `npm run test:e2e` when a change touches communication with HA, SSH or sync.
- Keep tests that catch a plausible regression or meaningfully isolate its cause. Test outcomes independently of the implementation; share setup without hiding the action or expected result.
- Aim for neutral or negative source growth in refactors. Report source and test changes separately after substantial work and explain significant growth. Never trade clarity or safety for a count.
