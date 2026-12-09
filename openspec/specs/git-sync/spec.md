# git-sync Specification

## Purpose

Lets agents and people reconcile explicitly owned editor-managed resources with a selected HA instance without silently overwriting changes on either side.

## Requirements

### Requirement: Versioned workspace ownership
The canonical current workspace directory SHALL contain `hactl-sync.json`, a strict versioned manifest mapping owned supported resource IDs to relative body files or explicit deletion entries. Automation, script and scene body files SHALL contain JSON objects. Sync SHALL reject duplicate identities or paths, unknown kinds, fields or versions and paths outside the workspace, including symlink escapes. Missing bodies and removed entries SHALL NOT cause HA deletes.

#### Scenario: Missing owned body
- **WHEN** a manifest entry names a body that is missing
- **THEN** planning fails without an HA write

### Requirement: Explicit target enrollment
`hactl sync enroll <context> <url>` SHALL confirm the context and normalized URL selected by trusted local settings without overriding them. Private enrollment SHALL bind the canonical workspace path, enrollment ID, context and normalized URL. No workspace input SHALL provide endpoints, credentials, SSH settings, remote paths or executable hooks.

#### Scenario: Separate checkout
- **WHEN** a user runs sync from another checkout of the same Git revision
- **THEN** it requires its own enrollment and does not reuse the first checkout's baseline

### Requirement: Target changes invalidate enrollment
Sync SHALL refuse a changed context name or normalized URL before contacting HA. Switching or replacing a target SHALL require `sync enroll --replace` without carrying baselines or plans into the new enrollment. HA exposes no stable instance ID, so a different instance at the same URL is not detected.

#### Scenario: Repository selects a different existing profile
- **GIVEN** an enrolled workspace's project settings select a different locally defined context
- **WHEN** the user applies an old plan
- **THEN** sync refuses before contacting HA and neither enrollment nor baseline changes

### Requirement: Supported editor resources and confirmed absence
Sync SHALL support automations, scripts and scenes through the editor REST API, without SSH or host file fallback. Live reads SHALL distinguish present, confirmed absent and unavailable. Only HA's JSON `Resource not found` 404 for an editor config SHALL establish absence; other 404s, read errors and permission refusals SHALL NOT.

#### Scenario: Endpoint capability is unknown
- **WHEN** the editor route answers a plain-text 404 instead of HA's JSON `Resource not found`
- **THEN** the resource is unavailable and no create is proposed

### Requirement: Editor creates shall not shadow live YAML IDs
An editor-managed create SHALL require API evidence the item is missing and a successful live ID check showing no matching YAML-defined resource, both at plan and immediately before write.

#### Scenario: ID held by a YAML-defined automation
- **WHEN** an owned proposed create has an ID used by a visible YAML-defined automation
- **THEN** the plan reports a conflict naming it and proposes no create

### Requirement: Adopt and pull explicit resources
`hactl sync adopt <kind> <id>` SHALL add a selected live body without overwriting a local entry or file, except as allowed by `--overwrite`. `hactl sync pull <kind> <id>` SHALL reread and import only selected HA-only drift without replacing local edits or adopting implicitly. Pulling an HA deletion SHALL require `--accept-deletion`. Neither command SHALL mutate HA or invoke Git.

#### Scenario: API-visible host edit
- **GIVEN** an enrolled resource's local body matches its baseline
- **WHEN** a backing-file edit changes the editor API result and the user pulls it
- **THEN** the intended local body and accepted baseline are updated without changing HA

### Requirement: Local exports are recoverable
Adopt and pull SHALL record a baseline only after verifying the intended local state is complete. After interruption, sync SHALL complete only safe bookkeeping or block affected operations for local repair without overwriting unrelated edits.

#### Scenario: Local body changed during interruption
- **WHEN** an interrupted pull is found and its intended result cannot be verified
- **THEN** sync requires local repair without overwriting the body or advancing its baseline

### Requirement: Three-way plan
`hactl sync plan` SHALL report unchanged, local-only, HA-only, converged, divergent and unavailable outcomes for explicitly owned IDs. It SHALL compare baseline, desired and live state with versioned semantic fingerprints in storage-normalized form and explicit absence. Existing bodies without baselines SHALL follow the unbaselined entry rule. New owned IDs with confirmed absence MAY propose a create if supported.

#### Scenario: Singular automation body
- **GIVEN** the local body uses `trigger` and `action` without an `id`
- **WHEN** HA adds `id` and stores semantically matching plural fields
- **THEN** the planner does not report drift

#### Scenario: Independent convergence
- **WHEN** local and HA changes produce the same semantic value
- **THEN** the plan reports convergence and proposes no HA write

### Requirement: Review plans without storing raw bodies
Plan review SHALL print redacted JSON with plan ID, context and normalized URL, and ordered outcomes, operations and field changes. The private plan SHALL bind enrollment, input digest, normalization version, desired fingerprints and exact live hashes or confirmed absence. It SHALL NOT store raw bodies.

#### Scenario: Preview a credential-bearing update
- **WHEN** an owned resource has changed fields that shared redaction would hide
- **THEN** plan review reports the proposed write with those values redacted

### Requirement: Named sides in plan field changes
Plan review field changes SHALL name the sides `live` (Home Assistant's current value) and `local` (the workspace's desired value), omitting an absent side. Custom-component file changes SHALL print as `added`, `changed` and `removed` lists relative to live.

#### Scenario: HA-only drift names its live side
- **GIVEN** a config field changed in HA while the workspace still matches the baseline
- **WHEN** the user reviews a plan
- **THEN** the field change shows HA's new value as `live` and the workspace's value as `local`, and apply leaves the resource untouched

### Requirement: Plan-bound guarded apply
`hactl sync apply <plan-id> --approve <plan-id>` SHALL require matching IDs. Before writes, apply SHALL check enrollment, target, input digest, references and all write preconditions. Divergent, unavailable or unbaselined existing entries that differ from HA SHALL block apply; HA-only entries SHALL remain untouched. An approved converged entry MAY advance or record its baseline after rechecking both sides without a write.

#### Scenario: Approval for another plan
- **WHEN** the supplied approval ID does not match the plan ID
- **THEN** apply refuses without an HA write

### Requirement: Dispatch requires a fresh live precondition
Each sync write SHALL recheck the exact stored hash or confirmed absence just before dispatch, persist a private preimage for updates or deletes, and verify persistence by read-back. The recheck is client-side, not an atomic compare-and-swap. Stale input or live expectations SHALL fail with `conflict`. Standalone `apply --if-hash` semantics SHALL remain unchanged.

#### Scenario: A create plan becomes stale
- **WHEN** HA has a config or colliding live ID that was absent at planning
- **THEN** sync fails with `conflict` and does not write to that ID

### Requirement: Deletes require prior enrolled ownership
Sync SHALL delete only an ID with accepted ownership in the current enrollment, when an explicit tombstone is present in the digest-bound manifest and the delete is shown and approved in the plan. A tombstone alone SHALL NOT grant ownership.

#### Scenario: New tombstone
- **WHEN** a workspace adds a deletion entry for a resource never owned under this enrollment
- **THEN** sync refuses and sends no DELETE

### Requirement: Recoverable non-atomic apply
Once approval and enrollment are identified, apply SHALL journal before preflight. It SHALL distinguish refusal before dispatch, completion and halted apply after dispatch, recording verified, failed, unknown and unattempted operations. It SHALL return a journal ID on success or in the stderr hint on failure once a journal exists. Failure stdout SHALL remain empty.

#### Scenario: Late conflict after a verified write
- **WHEN** the next resource changes after preflight and a preceding operation already verified
- **THEN** apply fails with `conflict`, empty stdout and a journal ID in the stderr hint, preserving the preceding verified result

### Requirement: Persist progress before proceeding
Apply SHALL persist required preimages and in-flight records before dispatch and verified outcomes before baseline updates. It SHALL stop after failed or unresolved operations. After ambiguous dispatch or interruption, it SHALL reread, keep unresolved outcomes unknown, and complete only verified bookkeeping. It SHALL NOT replay writes or automatically undo them. Standalone rollback SHALL NOT accept sync preimages.

#### Scenario: Process exits during dispatch
- **WHEN** an approved apply finds an interrupted operation for its enrolled target
- **THEN** it rereads it, records verified or unresolved state, requires a fresh plan and sends no further writes

### Requirement: Local journal inspection
`hactl sync journal <journal-id>` SHALL read only private local journal state. It SHALL print redacted JSON with the journal and plan IDs, target, phase and per-operation kind, ID, operation and outcome. It SHALL NOT print raw preimages, contact HA or change state.

#### Scenario: Inspect after a failed apply
- **WHEN** a user supplies the journal ID from a failed apply
- **THEN** JSON distinguishes verified, failed, unknown and unattempted operations without contacting the instance

### Requirement: Persistence is not runtime activation
Sync SHALL neither reload nor restart HA explicitly. It SHALL describe API persistence separately from asynchronous reload, runtime activation and health, state that the editor API persists to its files even when the configuration does not load them, and distinguish API-visible backing-file drift from arbitrary host edits.

#### Scenario: Read-back succeeds before automatic reload
- **WHEN** the editor API reflects the newly stored body before runtime activation
- **THEN** the result reports persistence verification only

### Requirement: Sync state
Enrollments, baselines, plans, journals and preimages SHALL live in the `sync/` state subfolder.

#### Scenario: Sync writes under the state folder
- **WHEN** `hactl sync` records an enrollment, baseline, plan, journal or preimage
- **THEN** it lives in the `sync/` state subfolder

### Requirement: Enrolled dashboard ownership and saves
The sync workflow SHALL support a `dashboard` kind keyed by exact URL path, delegating lookup, evidence, comparison, reference checks, creates, saves and deletes to the standalone dashboard adapter, under the enrolled target, plan approval and private preimage rules. YAML-mode and unreadable dashboards, and any dashboard in recovery mode, SHALL be unavailable. An unlisted dashboard SHALL count as confirmed absent, and tombstones SHALL follow the general delete rule.

#### Scenario: YAML-mode dashboard
- **WHEN** an owned dashboard is in YAML mode
- **THEN** sync reports it unavailable and sends no save

#### Scenario: Storage dashboard without a body
- **WHEN** HA confirms an owned storage dashboard has no saved body
- **THEN** sync distinguishes it from a missing dashboard and may propose a first save guarded by its hash

#### Scenario: Body removed in HA
- **WHEN** an owned dashboard is still listed but its body disappears from HA
- **THEN** sync reports it and neither pulls a deletion nor writes a tombstone

#### Scenario: New owned dashboard
- **GIVEN** a new manifest entry names an unlisted URL path that no panel uses
- **WHEN** the user plans and applies
- **THEN** the approved plan creates the dashboard with its metadata and body and verifies both

#### Scenario: Path served by a panel
- **WHEN** a new owned dashboard's URL path is served by a built-in panel or YAML-mode dashboard
- **THEN** the plan reports a conflict and proposes no create

#### Scenario: Owned dashboard deleted in HA
- **WHEN** an owned dashboard disappears from HA's list and the user pulls it with `--accept-deletion`
- **THEN** sync writes a tombstone for it and advances the baseline without changing HA

#### Scenario: Approved tombstone
- **GIVEN** an owned, baselined dashboard's entry is replaced by a tombstone
- **WHEN** the approved plan is applied
- **THEN** sync backs it up as a private preimage, deletes it and verifies it is no longer listed

### Requirement: Workspace dashboard bodies
Sync SHALL store and export complete YAML 1.2 dashboard bodies, never patches, and the dashboard's `title`, `icon`, `sidebar` and `requireAdmin` in a required `meta` block on its manifest entry. Adopt and pull SHALL write both. Three-way planning SHALL compare metadata and body together using the dashboard adapter's semantic comparison.

#### Scenario: Reformatting versus moving a card
- **WHEN** a dashboard body changes only in comments or mapping key order
- **THEN** the plan shows no change, while reordering views or cards is a change

#### Scenario: Title changed in HA
- **GIVEN** an owned dashboard's local entry matches its baseline
- **WHEN** its title is changed in HA and the user pulls it
- **THEN** only the entry's `meta.title` and the baseline change, and the body file is untouched

#### Scenario: Entry without meta
- **WHEN** a dashboard manifest entry has no `meta` block
- **THEN** planning fails without an HA write

### Requirement: Enrolled component tree ownership
The sync workflow SHALL support a `custom-component` kind keyed by allowed domain with a relative directory body. It SHALL apply the component adapter's scope and tree checks, refuse overlapping ownership, and bind approval to the captured tree and to the SSH target and config folder recorded at enrollment. A workspace SHALL NOT enable SSH or allow a domain.

#### Scenario: Tree changes after review
- **WHEN** a component file changes locally after the plan was reviewed
- **THEN** approved apply refuses the changed input before dispatch

#### Scenario: Config route changes after enrollment
- **WHEN** the context now resolves to a different SSH target or config folder
- **THEN** sync refuses component operations until re-enrolled

### Requirement: Reconcile components by their manifests
Sync SHALL use the component adapter's manifests, which exclude runtime caches, for baselines, drift and preconditions, with the three-way plan and recovery rules. Adopt and pull SHALL NOT overwrite local edits. Plans SHALL show redacted file-level outcomes. A baseline SHALL advance only after a verified change.

#### Scenario: Diverging edits
- **WHEN** an owned component has incompatible live and local edits relative to its baseline
- **THEN** the plan reports divergence and apply does not push it

### Requirement: Refuse component deletions
Sync SHALL refuse component tombstones, missing owned directories, previously present trees now absent in HA, and plans that would remove live files, without inferring or silently reconciling a deletion.

#### Scenario: Live file omitted
- **WHEN** the desired tree omits a file that is still present in HA
- **THEN** sync reports the change as unsupported and does not push it

### Requirement: Preserve restart evidence
Sync SHALL carry a verified component change's restart requirement into apply results and journals, including when a later operation fails. An unresolved dispatch SHALL be recorded as unknown. Sync SHALL NOT check the configuration, reload or restart HA.

#### Scenario: A later operation fails
- **WHEN** a verified component push is followed by a failed operation in the same plan
- **THEN** journal inspection still reports that the verified change requires a restart

### Requirement: Enrolled helper ownership
The sync workflow SHALL support a `helper` kind keyed by `<domain>.<id>` with JSON body files, delegating reads, normalization, guards, creates, replacements and deletes to the standalone helper adapter under the enrolled target, plan approval and private preimage rules. YAML-defined helpers SHALL be unavailable. Tombstones SHALL follow the general delete rule.

#### Scenario: New owned helper
- **GIVEN** a new manifest entry names a helper that HA does not list and no YAML helper uses
- **WHEN** the user plans and applies
- **THEN** the approved plan creates it with the requested ID and verifies it

#### Scenario: Default filled by HA
- **WHEN** the local body omits a setting that HA stores with its default value
- **THEN** the plan shows no drift for that helper

#### Scenario: YAML-defined helper
- **WHEN** an owned ID belongs to a YAML-defined helper
- **THEN** sync reports it unavailable and proposes no write

### Requirement: Unbaselined entries
An existing live config whose manifest entry has no baseline SHALL plan as converged when its local body semantically matches HA, so an approved apply records the baseline without an HA write. Otherwise it SHALL plan as divergent and blocked, with a reason naming `sync adopt --overwrite`. An unbaselined tombstone SHALL still grant no ownership.

#### Scenario: Fresh checkout
- **GIVEN** a newly enrolled workspace whose entries match HA but have no baselines
- **WHEN** the user plans and applies the plan
- **THEN** every entry is converged, apply writes nothing to HA and the next plan reports them unchanged

#### Scenario: Unbaselined entry differs
- **WHEN** an entry without a baseline differs from HA
- **THEN** the plan reports it divergent and blocked, naming `sync adopt --overwrite`

### Requirement: Adopt over an unbaselined entry
`hactl sync adopt <kind> <id> --overwrite` SHALL replace the local body of an existing manifest entry without a baseline with HA's, at the entry's path, and record the baseline without changing HA. It SHALL fail with `conflict` and write nothing for an entry that has a baseline, pointing to `sync pull`, for a deletion entry, or for an ID without a manifest entry.

#### Scenario: Overwrite an unbaselined entry
- **GIVEN** a manifest entry without a baseline whose local body differs from HA
- **WHEN** the user runs `hactl sync adopt <kind> <id> --overwrite`
- **THEN** the local body is replaced with HA's at the same path and the baseline is recorded

#### Scenario: Overwrite a baselined entry
- **WHEN** the user runs `hactl sync adopt` with `--overwrite` for an entry that has a baseline
- **THEN** it fails with `conflict`, writes nothing and points to `sync pull`

### Requirement: Lost sync state is documented
`sync enroll --help` and the `sync` help SHALL state that enrollment and baselines live in the private state folder outside the workspace, that a new checkout or lost state needs `sync enroll` again and starts without baselines, and how unbaselined entries are then recovered.

#### Scenario: Read the enroll help
- **WHEN** the user runs `hactl sync enroll --help`
- **THEN** it explains where baselines live and how to recover entries after enrolling again

### Requirement: List changes by element
Plan review SHALL report differences in list values by element: `inserted` with its local index, `removed` with its live index, `moved` with both, and changes inside an element matched on both sides under its nested local path, plus its live path when the indexes differ. Elements SHALL be matched by equal content first, then by similar shape, never by position alone. Field changes outside lists keep the `live` and `local` sides.

#### Scenario: Step inserted in the middle
- **GIVEN** an owned automation whose local `actions` gains one step at index 1
- **WHEN** the user reviews a plan
- **THEN** the review reports one inserted element at local index 1 and no changes for the later steps

#### Scenario: Step split and renamed
- **GIVEN** a local `variables` step split into two and other steps given new aliases
- **WHEN** the user reviews a plan
- **THEN** the review reports one inserted step and only the alias changes of the other steps

#### Scenario: Steps reordered
- **WHEN** two unchanged steps swap places locally
- **THEN** the review reports them as moved with their live and local indexes

### Requirement: Plan summary
`hactl sync plan --summary` SHALL save the same private plan as `sync plan` and print redacted JSON with the plan ID, context, URL, counts per outcome and per operation, and per entry its kind, ID, outcome, operation, blocked reason and number of field changes, without field values.

#### Scenario: Summarize before applying
- **WHEN** the user runs `hactl sync plan --summary`
- **THEN** it prints counts and one line per entry without field values, and the printed plan ID applies exactly as a full review's would

### Requirement: Adopt export path
`hactl sync adopt` SHALL write the export at `--path <relative-path>` when given, else at the path from the manifest `layout` template for the kind with `{id}` replaced by the ID, else at the kind's default path. The chosen path SHALL pass the workspace path rules and the kind's file type, and SHALL NOT be in use by another entry or an existing file; otherwise adopt fails without writing.

#### Scenario: Adopt into a folder
- **WHEN** the user runs `hactl sync adopt automation evening_lights --path automations/evening_lights.json`
- **THEN** the body is written there and the manifest entry names that file

#### Scenario: Layout template
- **GIVEN** the manifest layout maps `script` to `scripts/{id}.json`
- **WHEN** the user adopts script `wake_up` without `--path`
- **THEN** the body is written to `scripts/wake_up.json`

#### Scenario: Wrong file type
- **WHEN** the user adopts a dashboard with `--path dashboards/main.json`
- **THEN** adopt fails with `usage_error` and writes nothing

### Requirement: Existing entries keep their path
`--path` and the manifest `layout` SHALL only choose the path of a new entry. `sync adopt --overwrite` and `sync pull` SHALL keep the entry's existing path, and `--path` combined with `--overwrite` SHALL fail with `usage_error` before connecting.

#### Scenario: Overwrite with a path
- **WHEN** the user runs `hactl sync adopt automation evening_lights --overwrite --path automations/evening_lights.json`
- **THEN** it fails with `usage_error`, opens no connection and writes nothing

#### Scenario: Overwrite ignores the layout
- **GIVEN** the manifest layout maps `automation` to `automations/{id}.json` and an unbaselined entry names `automation-evening_lights.json`
- **WHEN** the user runs `hactl sync adopt automation evening_lights --overwrite`
- **THEN** HA's body is written to `automation-evening_lights.json` and the entry keeps that path

### Requirement: Manifest layout
`hactl-sync.json` MAY contain a `layout` object mapping sync kinds to relative path templates, each containing `{id}` exactly once. Unknown kinds, templates without `{id}` and templates that cannot yield a valid workspace path SHALL fail planning and every sync command that reads the workspace. Adopt and pull SHALL preserve `layout` when rewriting the manifest.

#### Scenario: Template without placeholder
- **WHEN** the layout maps `automation` to `automations/all.json`
- **THEN** sync fails with `config_error` naming the template, without contacting HA

#### Scenario: Pull keeps the layout
- **GIVEN** a manifest with a layout
- **WHEN** the user pulls HA-only drift for an owned entry
- **THEN** the rewritten manifest still contains the same layout
