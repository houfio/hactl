# Design

## Context

`lovelace/dashboards/list` returns every named dashboard with `url_path` and `mode` (`storage` or `yaml`); the default dashboard is not in it. `lovelace/config` and the admin-only `lovelace/config/save` take a `url_path`.

## Decisions

- **Resolution.** Look up the exact `url_path` in the dashboard list first. Absent from the list means `not_found`. Reads need no admin token; saves do.
- **Evidence.** For a listed storage dashboard, `config_not_found` with HA's "No config found." message means no saved body; any other error is unavailable. HA uses the same code for unknown paths and raises it for every storage dashboard in recovery mode, so check `recovery_mode` from `get_config` first and refuse with `ha_error` in that mode. YAML-mode dashboards are readable but never writable (HA answers "Not supported").
- **Bodies.** HA saves whatever object or string it is given and returns it unchanged. Accept only one YAML 1.2 mapping of JSON-compatible values (bounded size, depth and aliases; duplicate keys and custom tags refused) or an RFC 6902 patch applied in memory to the live body; send a complete object. A stored string body is reported but cannot be patched.
- **Comparison.** Hash canonical JSON of the raw body (keys sorted). The semantic diff ignores mapping order and keeps sequence order. Check the complete body with the existing literal reference check in `src/commands/config-refs.ts`; card semantics and templates are not validated. Refuse bodies containing redaction placeholders.
- **Guards.** A save requires `--if-hash` or, for a confirmed missing body, `--if-absent`. Recheck mode, recovery mode and the live hash immediately before saving; mismatch fails with `conflict`.
- **Backups and rollback.** Before replacing a body, write a private backup in `backups/` with kind `dashboard`, the URL path, context and normalized URL. A first save has no preimage, so rollback cannot clear the body. Rollback reuses the save guard and read-back.
- **Shared rules.** Replace the "only apply backups" wording in `redaction` and the fixed `backups/` wording in `config` with rules that let each capability name its private recovery data and state subfolder.

## Risks / Trade-offs

Client-side checks are not atomic. Read-back proves persistence, not that the frontend renders the body. The default dashboard stays out of scope because its mode is not reported as directly as named dashboards'.
