# Tasks

## 1. Show and lift restrictions

- [ ] 1.1 Print `disabled` and `hidden` of entities and devices with their source: `true`, `integration`, `device` or `config_entry`. Test each source, omission when off, that search still skips disabled devices, and help.
- [ ] 1.2 Add `integration` to the flags of entities and devices. Test both flags and kinds, `false`, null and omission, `true` replacing it, unchanged round trips, setting it where it does not apply, an invalid value, owner restrictions as a `noop` without a request for the flag, and that it does not count as customised.
- [ ] 1.3 Report `restartRequired` in apply and push results when HA asks for a restart. Test both.
- [ ] 1.4 Explain the values, the delayed reload and restarts in apply help. Verify with the help tests.

## 2. Manage area sensors

- [ ] 2.1 Add `temperatureEntity` and `humidityEntity` to areas. Test create, update and clear, an unknown reference, a refusal by HA, and that deleting or renaming the sensor lists the area as affected.
- [ ] 2.2 Explain them in apply help. Verify with the help tests.

## 3. Write complete documents

- [ ] 3.1 Add the export hook and use it for `get --config` and pull. Test every registry kind, the field order, applying an export unchanged, creating from a document with unset fields, and that other kinds export as before.
- [ ] 3.2 Keep existing workspaces valid. Test that a short file and its lock report no change and stay untouched, that a complete file gives the same lock hash, and that items with a setting that was not managed before report a change in HA, are skipped by push and updated by pull.
- [ ] 3.3 Explain complete files and flag values in pull help. Verify with the help tests.

## 4. Integration checks

- [ ] 4.1 Run `npm run check` and `openspec validate complete-registry-files --strict` and resolve failures.
- [ ] 4.2 On a disposable instance, pull one item of every registry kind and push it back without a write. Enable an entity that its integration disables by default and confirm that it gets a state after the reload. Set and clear area sensors. Disable a config entry and confirm that its entity files stay clean.
- [ ] 4.3 With read-only access to an existing instance, preview a pull of several entities and confirm that the values match Home Assistant.
