# Tasks

## 1. Show and lift restrictions

- [ ] 1.1 Add `disabledBy` to entity lists and detail and to device detail, and `hiddenBy` to entity detail. Test the user, integration, device and config entry sources.
- [ ] 1.2 Give an explicit `false` its own meaning in entity and device apply. Test both flags and kinds, omission and null, a second apply that is a `noop`, the preview diff, `true` still failing with `conflict`, and a restriction that remains after the write.
- [ ] 1.3 Report `disabledBy` for derived sources on noops and previews, and `restartRequired` when HA asks for a restart. Test both.
- [ ] 1.4 Explain the flag values, the delayed reload and restarts in apply help. Verify with the help tests.

## 2. Manage area sensors

- [ ] 2.1 Add `temperatureEntity` and `humidityEntity` to areas. Test create, update and clear, an unknown reference, a refusal by HA, and that deleting or renaming the sensor lists the area as affected.
- [ ] 2.2 Test a workspace from an earlier version: unaffected items stay `clean`, an area with a sensor reports `remote_modified`, push refuses it without writing and pull adds it.
- [ ] 2.3 Explain the area sensors in apply help. Verify with the help tests.

## 3. Write complete documents

- [ ] 3.1 Add the export hook and use it for `get --config` and pull. Test every registry kind, the field order, each flag source, applying an export unchanged, creating from a document with `null` fields, and that other kinds export as before.
- [ ] 3.2 Keep existing workspaces valid. Test that a short file and a lock from before the change stay `clean` and untouched, and that a complete file gives the same lock hash.
- [ ] 3.3 Keep a pending `false` when pull replaces, moves or force-replaces a file. Test each and a flag a user set in HA.
- [ ] 3.4 Report hidden work in status and push it. Test locked and unlocked files, `converged`, a derived source that does not block other changes, `check --workspace` and `restartRequired` in the push result.
- [ ] 3.5 Explain complete files and flag values in pull help. Verify with the help tests.

## 4. Integration checks

- [ ] 4.1 Run `npm run check` and `openspec validate complete-registry-files --strict` and resolve failures.
- [ ] 4.2 On a disposable instance, pull one item of every registry kind and push it back without a write. Enable an entity that its integration disables by default, confirm that it gets a state after the reload, restore the default and push again. Set and clear area sensors, and compare with the Home Assistant interface. Then disable the config entry and confirm that push still handles other items.
- [ ] 4.3 With read-only access to an existing instance, preview a pull of several entities and confirm that the values match Home Assistant.
