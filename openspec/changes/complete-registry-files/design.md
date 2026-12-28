# Design

## Context

HA stores a source per flag: `disabled_by` and `hidden_by`. The API accepts only `user` or null. `config_entry` and `device` follow from the owner: HA sets them only on items that are otherwise enabled and clears them when the owner is enabled. `integration` is chosen when an item is first registered. Once cleared, HA cannot restore it.

`fileForm` maps `user` to `true` and every other source to an absent field, so hactl cannot see or change it. It also drops unset fields, a leftover from when apply merged partial files. The form is hashed for the lock, compared, exported and written to files.

Areas have `temperature_entity_id` and `humidity_entity_id`. HA checks on every write that the entity has a state and measures the right thing.

## Goals / Non-Goals

**Goals:** Files that show the full managed state, and one rule for every field: leaving it out resets it to the default.

**Non-Goals:** Filling in defaults for documents HA stores as written: hactl would have to know the defaults of every trigger, action and card, which differ per version. Waiting for an integration to reload.

## Decisions

1. **Make the integration's choice a value.** `integration` in the form lets the existing comparison, preview, conflict guard and read-back handle it. Treating it as `null`, separate from `false`, was rejected: equal forms would hide a real change, which pull, status and verification would each need to work around.
2. **Leaving a flag out means `false`.** This is the rule for every other field. A short document therefore enables an item that its integration disabled. Keeping the restriction instead would make omission depend on the live item, which `apply` avoids everywhere else.
3. **Write derived sources as `false`.** The item itself is enabled and HA switches it on with its owner. Writing them by name would turn disabling one device or config entry into a change of all its files. Because the forms are equal, hactl sends nothing for the flag.
4. **Accept `integration` only where it already applies.** Anything else asks HA for something it cannot do and fails with `conflict`. `true` may replace it, as HA allows that.
5. **Separate the exported document from the hashed form.** A typed hook on the kind adds the unset fields for pull and `get --config`. Adding them to the form would make every existing lock entry stale. Kinds without the hook export their form as before.
6. **Accept drift instead of a lock migration.** Only `integration` and the area sensors are new in the form, and only when set. Affected items show up as changed in HA and the existing conflict guard protects them until a pull. A lock migration could not add the values, because they are only in HA.
7. **Treat area sensors as normal entity references.** Reference checks, impact previews and deletions then cover them without extra code. Nothing that one push creates can provide such a sensor, so the push order stays the same.
8. **One vocabulary for `get` and files.** A separate `disabledBy` would state the same fact in another way. Only owner sources differ: `get` describes the current state and a file the item's own setting. Values stay truthy, so filters on `disabled` still find every item that is off.
9. **Do not count `integration` as customised.** Unmanaged discovery lists what a user set.

## Risks / Trade-offs

- [A short document enables an item by surprise] → The preview shows it, and help recommends starting from an export. Push is guarded by the lock.
- [A new installation applies the integration's choice again] → It shows as changed in HA, like a lost name or area. Restoring all of them needs a forced push, as today.
- [Enabling reloads the integration] → HA waits 30 seconds after the last change and reloads once, also for many entities. Help explains the interruption.
- [`false` while the device or config entry is off] → The item stays off and apply reports `noop`. `disabled` in `get` tells why, and help points there.
- [Short and complete files exist side by side] → Rewriting matching files would touch the whole workspace and break the rule that pull leaves them alone.
- [An area sensor that is enabled in the same push has no state yet] → HA refuses it. Pushing again after the reload works.
