# Tasks

## 1. Scope and test route

- [x] 1.1 Add the `components` allowlist to the context shape and `ctx set --component` / `--no-components`. Test invalid domains, updates and that project settings cannot set it.
- [x] 1.2 Extend `scripts/dev-ha.ts` with an opt-in SSH sidecar whose `docker` CLI reaches the test container, and document it in the README's local testing section.
- [x] 1.3 Add a byte-capable SSH runner and the remote manifest read with the `/config` realpath, cache exclusions and bounds. Test missing SSH, unlisted domains, symlinks, hard links, special files, oversized trees and confirmed absence versus unreadable paths.

## 2. Transfer and verification

- [x] 2.1 Add `components pull` with `--dry-run`, verified export to a new directory and refusal of exports that redaction would change. Test interrupted transfers and a source changing during export.
- [x] 2.2 Add `components push` with `--dry-run`, `--if-hash` / `--if-absent`, the target lock, private preimages, per-file replacement and manifest read-back. Test stale hashes, omitted live files, no-ops, interrupted and unverifiable writes, and restart reporting.
- [x] 2.3 Exercise pull and push over the Docker route on the local test instance and read-only pulls over the HAOS route. Document the allowlist, flags, output, backups and restart in CLI help, and add `components push` to the commands that can change HA in root help. Run `npm run check` and `openspec validate add-custom-component-commands --strict`.
