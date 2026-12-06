# Design

## Context

SSH reaches the HA config either directly (the HAOS SSH app, where `/config` is a symlink to `/homeassistant`) or through `docker exec <container>` on the Docker host. Both provide `tar`, `find`, `stat`, `sha256sum`, `mktemp` and `mv`. Python writes `__pycache__/*.pyc` next to loaded component code.

## Decisions

- **Trusted scope.** The allowlist lives in the context (`components: [domain, …]`, set with `ctx set --component` and cleared with `--no-components`), never in project files. Domains must match HA's `^[a-z0-9_]+$`. The destination is always `<config>/custom_components/<domain>`, where `<config>` is `/config` resolved once with `realpath`; confinement checks are against that resolved root.
- **Manifest.** A sorted list of component-relative regular file paths with SHA-256 digests, excluding any `__pycache__` folder and `*.pyc` file. Symlinks, hard links (`stat` link count above 1), special files and paths escaping the tree are refused on either side. Bound file count, total bytes and depth. A missing tree is confirmed only by a successful `test ! -e` on the resolved path; any other failure is unavailable.
- **Transfer.** Stream a `tar` archive of regular files over SSH stdin or stdout through a new runner that handles bytes; never send commands from the source tree. Pull extracts into a temporary local directory, verifies it against the remote manifest, then renames it to the new `--out` directory. Push stages files in a temporary remote directory inside the component's parent, then replaces each changed file with `mv` (atomic per file, not per tree).
- **Guards.** Push requires `--if-hash` or, for a confirmed missing tree, `--if-absent`, rechecked immediately before replacing files, with a local lock per target among hactl processes. A desired tree that omits a live file is refused. A no-op writes nothing.
- **Preimages and results.** Before replacing files, save their bytes and the live manifest under `components/` in the state folder, refusing content that holds the active token. Verify the final remote manifest; report `restartRequired: true` for a verified change and `false` for a no-op. On a failed or ambiguous transfer, report which files are verified, unknown or untouched and never retry.
- **Local verification.** `npm run dev:up` gains an opt-in SSH sidecar with a `docker` CLI talking to the container engine, so the Docker route runs against the local test instance.

## Risks / Trade-offs

An external editor can race the client-side guard. Restoring replaced files does not remove files a push added. hactl does not certify component code or compatibility.
