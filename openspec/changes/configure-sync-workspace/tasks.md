# Tasks

## 1. Project settings

- [x] 1.1 Separate project and global validation in `src/local/settings.ts`. Test optional context and workspace, invalid paths and types, global rejection, nearest-only discovery and environment precedence in the context tests.
- [x] 1.2 Preserve the current file's workspace in `ctx use --project` and update `ctx` and `ctx use` help. Verify prior values survive, invalid files remain untouched and a new child file does not inherit parent keys.

## 2. Sync workspace

- [x] 2.1 Resolve the sync root independently of active context and validate every configured path component. Test omission, `.`, nested paths, traversal, symlinks, non-directories and invalid projects under an environment override before any HA access or writes.
- [x] 2.2 Route pull, push, status and offline forget through the same guarded root. Test calls from project, workspace and sibling directories, stable relative results, singleton and directory kinds, writer contention, stale paths and isolation from an old v1 lock even under force.
- [x] 2.3 Support targeted first pull into a missing root. Test side-effect-free previews, successful initialization, failed reads, concurrent initialization and local failure for other operations without fallback.
- [x] 2.4 Update sync help with setup, recovery and relative path examples. Verify offline help and test that explicit apply and flow inputs still resolve from the caller.

## 3. Integration verification

- [x] 3.1 Run `npm run check` and `openspec validate --all --strict`. Compare source and bundle from multiple working directories against disposable HA using targeted pull, status, push preview and offline forget. Verify the root stays free of managed artifacts and the workspace lock remains version 1. Check existing-workspace behavior read-only against a second instance when reachable.
