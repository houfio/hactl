# Tasks

## 1. Config-entry lifecycle

- [ ] 1.1 Add `integration reload` with exact lookup, refusal of entries without unload support and of disabled entries, and reread of the resulting state. Test the refusals send no request, `require_restart`, a non-`loaded` result, a missing entry, a non-admin refusal and an unknown outcome after a transport failure.
- [ ] 1.2 Add `integration delete` with the registry-based `--dry-run` preview, approval hash and final `not_found` verification. Test sole-entry versus shared devices, an unreadable registry without an approval hash, a stale hash after a device or entity change, deletion failure and an unverifiable result.

## 2. Discovery and effects

- [ ] 2.1 Add the `integration` kind to `related` and `search`. Test unknown entries, owned devices and entities, entry ID, title and domain matching, type filters and redaction.
- [ ] 2.2 Generalize the effect classification in root help, list `integration` among the commands that can change HA, and widen the `conflict` meaning. Document reload uncertainty, preview scope, approval and irreversible removal in CLI help.
- [ ] 2.3 Exercise reload and delete on a disposable instance, including an entry without unload support and a helper entry whose entities sit on another entry's device. Run `npm run check` and `openspec validate add-integration-lifecycle --strict`.
