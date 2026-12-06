# Design

## Decisions

- Use the existing context, SSH authentication and container selection. Add a per-context allowlist managed through trusted local context settings, never through project configuration. Derive the destination from the validated literal domain and the platform's existing `/config` view. No remote path, endpoint, container or command comes from a source tree.
- Fingerprint a sorted component-relative manifest of regular file names and SHA-256 byte digests; include a distinct missing-tree expectation. Compare the complete captured source and destination manifests, not file times or a guessed version. Stage and validate an immutable input before dispatch, bound file count, bytes and path depth, and use a target-scoped lock among hactl operations. Constrain path resolution during staging and replacement as well as during discovery.
- Do not stage or interpret repository-provided shell commands; transfer ordinary files only, without preserving special filesystem metadata. The runtime may later load trusted component code after an operator restarts it; hactl does not certify code or compatibility.
- Journal enough to distinguish a verified result from a failed or unknown transfer. Make per-file replacement atomic where supported, not the entire directory transaction. Keep manifest-bound backups outside Git, private and usable as a reviewed source for a later guarded push. Restoring overwritten files is not an automatic reversal of newly added files.

## Risks / Trade-offs

An external editor can race a client-side guard. Abort remaining writes on detected interference, report partial or unknown outcomes and never retry an ambiguous write automatically.
