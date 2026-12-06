# Tasks

## 1. Registry operations

- [ ] 1.1 Add typed area/floor/label create, update and delete, plus typed entity/device update. Test omitted fields, clears, unknown references and unsupported payloads.
- [ ] 1.2 Exercise supported HA operations for main-entity and automatic ID behavior, including collision and unsupported capability. Test exact entity identity through an ID change.

## 2. Review and guards

- [ ] 2.1 Add redacted previews, target-bound live preconditions, private preimages and read-back. Cover stale references, cascade previews, refusal on unavailable impact, no-op and mismatched read-back.
- [ ] 2.2 Document command effects at root and route level. Run `npm run check` and `openspec validate add-registry-mutations --strict`.
