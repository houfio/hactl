# git-sync Specification

## Purpose

Lets people and agents review Home Assistant configuration in Git and reconcile selected resources with a specific instance without silently overwriting edits made on either side.

## ADDED Requirements

### Requirement: Versioned workspace ownership
The workspace SHALL contain a versioned manifest mapping explicitly owned resource kinds and stable config IDs to local files or explicit deletion entries. It SHALL reject duplicate identities or file paths, unknown manifest versions and files outside the workspace, including via symlinks. A missing file or removed manifest entry SHALL NOT delete a live resource.

#### Scenario: Missing owned file
- **WHEN** a tracked resource's body is missing without an explicit deletion entry
- **THEN** planning fails without mutating HA or interpreting the missing file as a deletion

### Requirement: Sync target is locally trusted
Sync SHALL resolve its named context through hactl's existing settings and require explicit confirmation of the resolved target at enrollment and approval at apply. Workspace files SHALL NOT supply host definitions, URLs to connect to, SSH settings, credentials, remote filesystem paths or executable hooks.

#### Scenario: Repository supplies an endpoint or hook
- **WHEN** a manifest contains a target URL or a deployment hook
- **THEN** sync rejects it without contacting that URL or running the hook

### Requirement: Target-bound baseline
Sync SHALL store last accepted canonical config hashes or confirmed absence in private state outside the workspace, bound to the workspace enrollment, context and normalized instance identity. It SHALL NOT reuse a baseline across contexts or target changes. A new or replaced target requires explicit enrollment; sync SHALL NOT silently treat unknown state as absence.

#### Scenario: Context is repointed
- **GIVEN** a workspace has an accepted baseline for a context
- **WHEN** that context's normalized URL changes
- **THEN** the baseline cannot be used to produce an applicable plan for the new destination

### Requirement: Adopt an existing resource
`hactl sync adopt <kind> <id>` SHALL export an explicitly selected supported live resource to a local workspace and record its initial baseline for the enrolled target. It SHALL NOT overwrite an existing workspace entry or body, or mutate HA.

#### Scenario: First adoption
- **WHEN** a user adopts an existing editor-managed automation with no workspace entry or destination file
- **THEN** sync writes its manifest entry and deployable local body and records the live baseline without changing the automation

### Requirement: Three-way plan
`hactl sync plan` SHALL compare the target baseline, workspace desired state and live API state by stable ID, including confirmed absence. It SHALL report unchanged, local-only, HA-only, converged, divergent and unavailable results. Comparisons SHALL use the form HA stores configs in, as guarded apply's read-back does. Only an explicit managed scope SHALL be examined for writes; an unavailable resource SHALL NOT be treated as absent, nor SHALL an ID that a YAML-defined resource uses.

#### Scenario: HA host edit visible in the editor API
- **GIVEN** the workspace body still matches the baseline
- **WHEN** a direct edit to the editor-managed backing file changes the config returned by the HA API
- **THEN** the plan reports HA-only drift and does not propose overwriting it

#### Scenario: Conflicting changes
- **GIVEN** Git and HA each changed an owned resource from its accepted baseline to different values
- **WHEN** the user plans and tries to apply the revision
- **THEN** sync reports a conflict, refuses to apply the plan, and does not automatically merge or overwrite either version

#### Scenario: Body in singular form
- **GIVEN** the workspace body of an owned automation uses `trigger` and `action` and has no `id`
- **WHEN** HA stores the same automation with `id`, `triggers` and `actions`
- **THEN** the plan reports it unchanged rather than drifted

#### Scenario: ID held by a YAML-defined automation
- **GIVEN** a new owned automation's ID is already used by a YAML-defined automation
- **WHEN** the user plans
- **THEN** the plan reports a conflict naming that entity and proposes no create

#### Scenario: New resource or independent convergence
- **WHEN** a new, explicitly owned automation is absent on the target, or both sides changed an existing resource to the same semantic value
- **THEN** the plan proposes a create guarded by expected absence in the first case and no HA write in the second

### Requirement: Pull HA-only drift explicitly
`hactl sync pull <kind> <id>` SHALL recheck the live and local versions, update only a selected HA-only change, and record a new baseline only after the local change succeeds. It SHALL NOT overwrite differing local edits, automatically adopt unmanaged resources, mutate HA or invoke Git. Pulling an HA-side deletion SHALL require explicit acknowledgement.

#### Scenario: Pull an edit made on HA
- **WHEN** the user pulls a selected resource whose local body still matches the baseline and whose live body has changed
- **THEN** the local change is available for Git review and the HA instance is unchanged

### Requirement: Plan-bound guarded apply
`hactl sync apply <plan>` SHALL require explicit approval bound to the enrolled target, input digest and planned live state. Before any write it SHALL check the plan, target, input, references and live preconditions, rechecking each resource just before its write. The shared client-side guard SHALL accept either an expected hash or confirmed absence; unavailable is not absent. Apply SHALL reuse guarded config validation, private backups for overwrites or deletes, and read-back verification.

#### Scenario: An approved plan is stale
- **WHEN** a resource changes on HA after planning or the workspace content differs from the plan
- **THEN** apply fails with `conflict` and refuses to overwrite a newer value

#### Scenario: An expected create already exists
- **WHEN** an ID found absent during planning is found present before its write
- **THEN** apply fails with `conflict` and does not replace it

### Requirement: Deletes are explicit
Sync SHALL delete a supported resource only when a deletion is explicitly declared for an already owned ID, shown in the plan, and approved for that target. The first Lovelace adapter SHALL NOT create or delete dashboard metadata or clear a dashboard body.

#### Scenario: Removing a workspace entry
- **WHEN** a user removes an owned automation from the manifest
- **THEN** sync does not issue a DELETE even if the automation is still present on HA

### Requirement: Recoverable non-atomic apply
Sync SHALL journal each apply in private state and report which operations verified, failed, have an unknown outcome or were not attempted. It SHALL stop further writes on failure, update baselines only for verified outcomes, and reread the affected live resource after an ambiguous write before deciding its outcome. It SHALL NOT blindly retry or automatically undo writes across resources.

#### Scenario: Connection drops during an update
- **WHEN** a write may have committed but its response was lost
- **THEN** sync rereads that resource before classifying the result, records an unknown outcome if it cannot establish one, and does not blindly retry or continue after a failure

### Requirement: Editor-managed resource scope
Sync SHALL support automations, scripts and scenes exposed by HA's editor config REST API and existing writable storage-mode Lovelace dashboards addressed via `url_path`. It SHALL NOT use SSH, write files on the HA host directly, or fall back to a different dashboard. Permission errors and unsupported modes SHALL prevent writes.

#### Scenario: Dashboard mode cannot be written
- **WHEN** a selected dashboard is YAML-mode, an autogenerated default, nonexistent, or cannot be confirmed writable
- **THEN** sync identifies the reason it is unavailable and sends no save request

#### Scenario: Empty storage dashboard
- **WHEN** HA confirms that a named dashboard is storage-mode but has no saved body
- **THEN** sync distinguishes it from a nonexistent dashboard and allows an explicitly planned first body save guarded by expected absence

### Requirement: Dashboard YAML authoring
Sync SHALL accept a single local YAML 1.2 mapping for an owned dashboard, parse it to JSON-compatible data, and compare it semantically before sending it to the Lovelace API. It SHALL preserve sequences and unknown custom card keys, reject duplicate keys, unsupported tags (including `!include` and `!secret`) and non-JSON values, and SHALL NOT promise to round-trip formatting or comments.

#### Scenario: Reformatting versus moving a card
- **WHEN** only YAML formatting, comments or mapping key order change
- **THEN** the dashboard is a no-op, while a change to view or card sequence is reported as a change

### Requirement: Discoverable behavior and verification limits
Root and sync help SHALL document command scope, flags, outputs, target approvals, drift, errors, and local writes. Help SHALL distinguish API persistence, asynchronous reload, and runtime health; explain that API reads do not necessarily reflect arbitrary or un-reloaded host edits; and state that sync neither reloads nor restarts HA explicitly.

#### Scenario: Persistence is verified before reload
- **WHEN** an editor API read-back matches the saved automation but the asynchronous HA hook has not finished
- **THEN** the result reports persistence verification only, not that the automation ran successfully or that the new config is active
