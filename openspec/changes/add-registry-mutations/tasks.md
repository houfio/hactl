# Tasks

## 1. Registry operations

- [ ] 1.1 Add typed area, floor and label create, update and delete, plus entity and device update. Test omitted fields, clears, unsupported fields and invalid combinations without connecting.
- [ ] 1.2 Validate floor, area and label references before writing. Test that an unknown floor on an area and an unknown label are refused before any write.
- [ ] 1.3 Add explicit and automatic entity ID changes. Test collisions, cross-domain IDs, the automatic ID with pending name and area, an unavailable automatic-ID command, and tracking by registry ID after a rename.

## 2. Review and guards

- [ ] 2.1 Add `--dry-run` previews with before, after and delete impact, the approval hash, and recheck before dispatch. Test a stale hash after an affected record changes, a new area on a floor after its delete preview, and a no-op.
- [ ] 2.2 Verify by read-back and print before, after and affected records. Test a mismatched read-back and confirmed deletion.
- [ ] 2.3 Document fields, approval, impact and recovery limits in CLI help, and add `registry` to the commands that can change HA in root help. Exercise every operation on a disposable instance. Run `npm run check` and `openspec validate add-registry-mutations --strict`.
