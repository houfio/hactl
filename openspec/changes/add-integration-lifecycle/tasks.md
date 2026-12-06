# Tasks

## 1. Config-entry lifecycle

- [ ] 1.1 Add exact-ID reload with read-back; cover permission failures, unsupported entries, asynchronous states and ambiguous dispatch.
- [ ] 1.2 Add delete preview, approval and final verification. Test unreadable impact, changes after preview, stable digest, incomplete relationship coverage and deletion failure.

## 2. Indexed setting references

- [ ] 2.1 Verify Core reference support on compatible disposable HA versions. Expose authoritative IDs in `related` and `search`; test settings reference vs ownership, unavailable vs empty, filters, ranking/bounds and redaction.
- [ ] 2.2 Document command effects and discovery outputs in CLI help. Run `npm run check` and `openspec validate add-integration-lifecycle --strict`.
