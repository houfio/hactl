# Tasks

## 1. Target and transfer boundaries

- [ ] 1.1 Add trusted context allowlisting and reuse the HAOS/Docker SSH routing. Test missing SSH, unlisted domains, untrusted workspace settings and refusal before transfer.
- [ ] 1.2 Build manifest hashing and bounded staging; test unsafe paths, unsafe file types, byte changes without timestamp changes, and confirmed absence versus unreadable paths.

## 2. Standalone transfer and verification

- [ ] 2.1 Add standalone pull and push with read-only previews, exact live guards, private backups and read-back. Test stale state, no-op and no-delete behavior, interrupted and unverifiable writes, and restart signals.
- [ ] 2.2 Exercise both supported installations over SSH. Document arguments, effects, local output and recovery limits in CLI help. Run `npm run check` and `openspec validate add-custom-component-commands --strict`.
