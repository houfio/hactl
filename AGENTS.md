# Agent instructions

- Comment only what the code can't say: a non-obvious reason, an invariant, a workaround. Never restate a name or signature. Keep comments to one short line where possible.
- Ignore backwards compatibility: breaking changes are fine, and never migrate existing data or config files.
- The CLI is fully discoverable on its own: usage, behavior and output of every command go in its `--help`, never only elsewhere.
- Keep OpenSpec artifacts free of anyone's own setup: no real context names, devices or instance observations.
- Kind-specific logic lives only in `src/kinds/`, each kind declared with `defineKind`; engines (`get`, `apply`, `sync`, `search`, `related`, reference checks) stay kind-agnostic and get any new per-kind behaviour as a typed hook, never an `if (kind === …)`.
- No re-exports: import from the module that defines the symbol. Model variant-only fields as discriminated unions and narrow them instead of optional fields with `!`.
