# Design

## Context

Config entries are listed by `hactl get integrations` with their stable entry IDs. HA reloads and removes entries through admin-only REST endpoints, and relates entries to devices and entities through `search/related`.

## Decisions

- **Exact lookup.** Read the entry with `config_entries/get_single`. HA's `not_found` command error is the only evidence of a missing entry; other failures are unavailable, not absent.
- **Reload.** `POST /api/config/config_entries/entry/<id>/reload`. HA answers 200 for an entry with `supports_unload: false` and leaves it in `failed_unload` until restart, and answers 200 for a disabled entry without loading it. So refuse both with `conflict` before sending. HA waits for the reload, so reread the entry and report HA's `require_restart` together with the observed `state` and `reason`. Only `loaded` counts as a healthy reload. A transport failure after sending is an unknown outcome: reread and report, never resend.
- **Delete impact.** Build the preview from the registries, not from `search/related`. HA relates an entry to the devices its entities sit on, but removing the entry leaves devices it does not belong to. Entities with `config_entry_id` equal to the entry are removed. Devices whose `config_entries` contain only this entry are removed; devices with other entries are unlinked. Include the subentry count. If either registry read fails, the preview has no approval hash.
- **Approval.** The hash is SHA-256 over canonical JSON of the snapshot-style target fingerprint, entry ID, `modified_at`, `state`, `disabled_by` and the sorted impact IDs. Delete recomputes it immediately before sending; a mismatch fails with `conflict`. This is a client-side check, not a lock.
- **Delete and verification.** `DELETE /api/config/config_entries/entry/<id>`; report HA's `require_restart`. Verify with `config_entries/get_single` returning `not_found`. Keep no backup: HA offers no way to recreate an entry with its ID and data.
- **Discovery.** `related integration <entry-id>` checks the entry exists and passes `item_type: config_entry` to `search/related`. `search` gains an `integration` type over `config_entries/get` matching entry ID, title and domain, with `name` set to the title.
- **Effect classification.** Replace the closed list in `queries` with a rule: the read-only and local-only groups stay listed, and any other command can change HA only when its own capability says so. Root help still classifies every command.

## Risks / Trade-offs

HA may change how unload support and disabled entries behave; the refusals follow the tested release and fail closed. Removing an entry does not update automations, scripts or dashboards that refer to its entities.
