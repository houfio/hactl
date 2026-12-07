# Tasks

## 1. Dashboard kind

- [x] 1.1 After the dependencies land, register the `dashboard` kind with YAML body files and wire reads, comparison and saves through the dashboard adapter.
- [x] 1.2 Test enroll, adopt and pull with redaction, comment-only and key-order changes versus moved cards, a first save guarded by absence, YAML-mode and recovery-mode refusal, a removed body without a tombstone, and verified read-back.

## 2. Custom-component kind

- [x] 2.1 Register the `custom-component` kind with directory bodies, ownership overlap checks and the enrolled SSH target binding. Test overlapping paths, unlisted domains, a changed SSH target or config folder, and local changes after approval.
- [x] 2.2 Wire adopt, pull and apply through the component adapter. Test divergence, omitted live files, stale remote hashes, interrupted transfers, restart evidence after a later failure, and no implicit config check or restart.

## 3. Verification

- [x] 3.1 Exercise both kinds on the local test instance, using its SSH route for components. Run `npm run check` and `openspec validate extend-git-sync-kinds --strict`.
