# Tasks

## 1. List diff

- [ ] 1.1 Add the element-matching list diff and use it for sync plan review field changes only. Verify with unit tests for an insert in the middle, a split step with renamed aliases, a swap, a changed and moved element, nested lists, a redacted value inside an inserted element and the size cap fallback; `diff` and `apply --dry-run` tests stay unchanged.
- [ ] 1.2 Document the list entry shapes and matching rules in `sync plan --help`. Verify the help text in the CLI help test.

## 2. Summary

- [ ] 2.1 Add `sync plan --summary` with outcome and operation counts and one line per entry. Verify with tests that the saved plan is identical to a full review's and that a summary plan ID applies, and document it in `sync plan --help`.

## 3. Verification

- [ ] 3.1 Plan an automation with a split step and reordered steps against the local test instance and check the review reads as in the spec scenarios. Run `npm run check` and `openspec validate improve-sync-plan-review --strict`.

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
