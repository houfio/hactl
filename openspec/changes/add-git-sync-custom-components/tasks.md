# Tasks

## 1. Enrolled component adapter

- [ ] 1.1 After both dependencies land, register component tree ownership and digest inputs. Test overlapping paths, unsupported domains, changed policy and local changes after approval.
- [ ] 1.2 Wire adopt/pull and apply through the standalone adapter; test drift, secret-bearing exports, deletion refusal, stale remote hashes, interrupted transfers and verified-only baseline advancement.
- [ ] 1.3 Test journal restart signals and lack of implicit HA activation. Run `npm run check` and `openspec validate add-git-sync-custom-components --strict`.
