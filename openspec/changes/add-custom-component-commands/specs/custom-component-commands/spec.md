# Spec Delta

## ADDED Requirements

### Requirement: Trusted custom-component scope
`hactl components pull <domain>` and `hactl components push <domain>` SHALL use the active context's configured SSH target and trusted local allowlist. They SHALL only access the literal allowed domain under `/config/custom_components` in the context's HAOS or Docker config view. Missing SSH or a disallowed domain SHALL fail before transfer. Workspace data SHALL NOT supply paths, credentials, commands or connection settings.

#### Scenario: Checkout attempts to broaden scope
- **WHEN** workspace data names a domain not on the trusted local allowlist
- **THEN** it is refused without reading or writing that component

### Requirement: Confine and bound component transfers
The adapter SHALL reject traversal, symlink or hard-link escapes, special files and trees over documented bounds in source or destination. It SHALL fingerprint a sorted manifest of component-relative regular file paths and SHA-256 byte digests.

#### Scenario: A file links outside the tree
- **WHEN** the source tree contains a symlink to a path outside it
- **THEN** neither command follows that path or publishes any files

### Requirement: Pull an exact, reviewed component tree
`hactl components pull <domain> --out <directory>` SHALL export a complete verified tree to a new local directory without changing HA or replacing local files. It SHALL refuse an export changed by redaction or containing the active token, without claiming other files are safe to commit. It SHALL report the verified remote manifest hash. `--dry-run` SHALL show redacted transfer metadata and the hash without writing the output directory.

#### Scenario: Interrupted export
- **WHEN** a transfer fails or the source changes before the downloaded files match the remote manifest
- **THEN** no destination tree is published

### Requirement: Push with a remote file-hash precondition
`hactl components push <domain> --from <directory>` SHALL support a read-only `--dry-run` reporting redacted file changes and the exact live manifest hash or confirmed absence. A push SHALL require exactly one of `--if-hash <sha256>` or `--if-absent` and recheck it immediately before dispatch. An unavailable read SHALL NOT establish absence.

#### Scenario: Live file edited after preview
- **WHEN** the remote tree has a different manifest hash at dispatch
- **THEN** push fails with `conflict` and leaves the tree untouched

### Requirement: Preserve files and private preimages
Push SHALL refuse input that would remove live files and SHALL NOT write on a matching no-op. Before replacing any existing files, it SHALL save their original bytes and manifest in owner-only local storage with files mode `0600`, refusing a backup containing the active token. Raw file and backup bytes SHALL NOT appear in review, errors or journals.

#### Scenario: Source omits a live file
- **WHEN** the desired tree is missing a file that remains in the live manifest
- **THEN** push refuses rather than removing it or reporting a verified match

### Requirement: Verified persistence and explicit restart
Push SHALL verify the resulting remote manifest before reporting persistence. A verified change SHALL report `restartRequired: true`; a verified no-op SHALL report `restartRequired: false`. Failed or ambiguous transfers, including partial writes, SHALL NOT be reported as successful and SHALL identify the verification and recovery status without automatically replaying writes. The commands SHALL NOT execute transferred files, check configuration, reload or restart HA.

#### Scenario: Changed files verify
- **WHEN** the final remote manifest matches the desired tree after a write
- **THEN** push reports that a restart is required without initiating one

### Requirement: Component command effects and help
In addition to the routes classified in `queries`, component pull and either preview SHALL NOT change HA and component push without preview can change its files. Help SHALL state the allowlist, flags, output, local effects, client-side guard, and backup and restart limits.

#### Scenario: Discover component command effects
- **WHEN** the user asks for root or component command help
- **THEN** it distinguishes pull and previews from mutating push and explains that restart is a separate action.
