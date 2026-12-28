# Design

## Context

HA stores one source per flag: `disabled_by` and `hidden_by`. The API accepts only `user` or null. `config_entry` and `device` are derived from the owner and HA recalculates them when it is enabled or disabled. Any other source except `user` is a default that applies when an item is first registered. Clearing it leaves null, so HA cannot tell later whether an item was enabled by a user or never restricted.

`fileForm` drops unset fields, a leftover from when apply merged partial files. It maps `user` to `true` and everything else to an absent field. The same form is hashed for the lock, compared, exported and written to files. `prepareRegistry` treats `false`, null and omission alike. `Desired.changed` already marks work that an equal form hides.

Areas have `temperature_entity_id` and `humidity_entity_id`. HA checks on every write that the entity has a state and measures the right thing.

## Goals / Non-Goals

**Goals:** Files that show the full managed state, and three distinct flag values, without a new lock format.

**Non-Goals:** Filling in defaults for documents HA stores as written: hactl would have to know the defaults of every trigger, action and card, which differ per version. Waiting for an integration to reload.

## Decisions

1. **Separate the exported document from the canonical form.** The form stays as it is and keeps serving hashes, comparison and diffs. A typed hook on the kind turns a live read into the complete document for `get --config` and pull; kinds without it keep exporting their form. Adding the fields to the form would make every existing lock entry stale.
2. **`null` means that no user made a choice.** It already equals omission in apply, so old and new files mean the same. Writing the source, such as `disabled: integration`, would add a value that cannot be applied.
3. **Write `false` for every enabled item.** HA cannot say which ones differ from the integration's default. The document records the state that exists, and applying it elsewhere produces that state.
4. **The hook also gets the local document.** A `false` in the file that HA does not yet reflect is a pending change, and the hash does not see it as an edit. Keeping it, also with `--force`, prevents pull from losing it silently. A `true` from a user in HA wins.
5. **Use `Desired.changed` for the hidden work.** `prepareRegistry` sets it when the input has `false` and the live source is neither null, `user` nor derived, and sends null for that field. Plans, conflicts and hash guards then work without changes, because the lock hash still matches.
6. **Verify the source, not only the form.** Equal forms would accept a write that HA ignored. The entity and device write checks the source in HA's reply and fails if it is still set.
7. **Status asks `prepare` when forms are equal.** For file kinds, a `changed` result turns an otherwise matching status into a local change. This needs no hook. It needs the parsed input next to its hash, so read the file once for both.
8. **Derived sources are a noop, not a conflict.** HA enables the item with its owner. Failing would block every push while a config entry is disabled for a while. `disabledBy` in the result explains why the item is still off. The noop result has to carry the extra fields that today only appear in previews.
9. **Add `disabledBy` and `hiddenBy` next to the booleans in `get`.** `disabled: true` stays easy to filter on.
10. **Treat area sensors as normal entity references.** Reference checks, impact previews and deletions then cover them without extra code. Nothing that one push creates can provide such a sensor, so the push order stays the same.
11. **Accept drift instead of a lock migration.** New settings enter the hash only when set. Affected items then show up as changed in HA, which is true from the file's point of view, and the existing conflict guard keeps push from clearing them. A lock migration could not add the values, because they are only in HA.
12. **Leave other entity settings out.** Device class, unit and precision are possible, but integrations also write the device class and keep their own values next to the user's unit. Voice exposure does not mark a user's choice at all. They can be added later in the same way as decision 11.

## Risks / Trade-offs

- [Longer files] → Mostly `null` lines, but the file no longer hides state.
- [Short and complete files exist side by side] → Rewriting matching files would touch the whole workspace and break the rule that pull leaves them alone.
- [Existing files with `disabled: false` start enabling entities] → That is what they say. Preview and status show it before a push.
- [Enabling reloads the integration] → HA waits 30 seconds after the last change and reloads once, also for many entities. Help explains the interruption.
- [Changing `false` to `null` does nothing] → HA has no way to restore the integration's default. Help says so.
- [`forget` can remove a file whose only unpushed change is a `false` flag] → The hash matches, so it is not seen as an edit. The preview still names the file.
- [An old document clears the new settings] → A normal push refuses with `conflict` until a pull. `apply` and a forced push do clear them, which the preview shows.
- [An area sensor that is enabled in the same push has no state yet] → HA refuses it. Pushing again after the reload works.
