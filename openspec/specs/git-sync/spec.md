# git-sync Specification

## Purpose

Lets agents and people reconcile explicitly owned editor-managed resources with a selected HA instance without silently overwriting changes on either side.

## Requirements

### Requirement: Versioned workspace ownership
The canonical current workspace directory SHALL contain `hactl-sync.json`, a strict versioned manifest mapping owned supported resource IDs to relative body files. Automation, script and scene body files SHALL contain JSON objects. Sync SHALL reject duplicate identities or paths, unknown kinds, fields or versions, deletion entries and paths outside the workspace, including symlink escapes. Missing bodies SHALL NOT cause HA deletes; removed entries follow the pruning rule.

#### Scenario: Missing owned body
- **WHEN** a manifest entry names a body that is missing
- **THEN** planning fails without an HA write

#### Scenario: Deletion entry
- **WHEN** a manifest entry contains `delete: true`
- **THEN** sync fails with `config_error` without contacting HA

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
`hactl sync adopt <kind> <id>` SHALL add a selected live body without overwriting a local entry or file, except as allowed by `--overwrite`. `hactl sync pull <kind> <id>` SHALL reread and import only selected HA-only drift without replacing local edits or adopting implicitly. Pulling an HA deletion SHALL require `--accept-deletion` and SHALL remove the entry, its body and its baseline. Neither command SHALL mutate HA or invoke Git.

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
Sync SHALL delete only an ID with an accepted baseline in the current enrollment and no manifest entry, when the delete is shown and approved in the plan and HA still matches that baseline. No workspace input SHALL request a delete of an ID the current enrollment does not own.

#### Scenario: New tombstone
- **WHEN** a workspace adds a `delete: true` entry for any resource
- **THEN** sync fails with `config_error` and sends no DELETE

#### Scenario: Never-owned resource
- **WHEN** HA has a resource the current enrollment never owned and the manifest does not list it
- **THEN** sync proposes no delete and sends no DELETE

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

### Requirement: Preserve restart evidence
Sync SHALL carry a verified component change's restart requirement into apply results and journals, including when a later operation fails. An unresolved dispatch SHALL be recorded as unknown. Sync SHALL NOT check the configuration, reload or restart HA.

#### Scenario: A later operation fails
- **WHEN** a verified component push is followed by a failed operation in the same plan
- **THEN** journal inspection still reports that the verified change requires a restart

### Requirement: Enrolled helper ownership
The sync workflow SHALL support a `helper` kind keyed by `<domain>.<id>` with JSON body files, delegating reads, normalization, guards, creates, replacements and deletes to the standalone helper adapter under the enrolled target, plan approval and private preimage rules. YAML-defined helpers SHALL be unavailable. Deletes SHALL follow the pruning rule.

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
An existing live config whose manifest entry has no baseline SHALL plan as converged when its local body semantically matches HA, so an approved apply records the baseline without an HA write. Otherwise it SHALL plan as divergent and blocked, with a reason naming `sync adopt --overwrite`.

#### Scenario: Fresh checkout
- **GIVEN** a newly enrolled workspace whose entries match HA but have no baselines
- **WHEN** the user plans and applies the plan
- **THEN** every entry is converged, apply writes nothing to HA and the next plan reports them unchanged

#### Scenario: Unbaselined entry differs
- **WHEN** an entry without a baseline differs from HA
- **THEN** the plan reports it divergent and blocked, naming `sync adopt --overwrite`

### Requirement: Adopt over an unbaselined entry
`hactl sync adopt <kind> <id> --overwrite` SHALL replace the local body of an existing manifest entry without a baseline with HA's, at the entry's path, and record the baseline without changing HA. It SHALL fail with `conflict` and write nothing for an entry that has a baseline, pointing to `sync pull`, or for an ID without a manifest entry.

#### Scenario: Overwrite an unbaselined entry
- **GIVEN** a manifest entry without a baseline whose local body differs from HA
- **WHEN** the user runs `hactl sync adopt <kind> <id> --overwrite`
- **THEN** the local body is replaced with HA's at the same path and the baseline is recorded

#### Scenario: Overwrite a baselined entry
- **WHEN** the user runs `hactl sync adopt` with `--overwrite` for an entry that has a baseline
- **THEN** it fails with `conflict`, writes nothing and points to `sync pull`

### Requirement: Lost sync state is documented
`sync enroll --help` and the `sync` help SHALL state that enrollment and baselines live in the private state folder outside the workspace, that a new checkout or lost state needs `sync enroll` again and starts without baselines, how unbaselined entries are then recovered, and that prunes not yet applied are then forgotten and their resources stay in HA unmanaged.

#### Scenario: Read the enroll help
- **WHEN** the user runs `hactl sync enroll --help`
- **THEN** it explains where baselines live and how to recover entries after enrolling again

#### Scenario: Read about pending prunes
- **WHEN** the user runs `hactl sync --help`
- **THEN** it states that losing sync state forgets prunes not yet applied without deleting anything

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
`hactl-sync.json` MAY contain a `layout` object mapping sync kinds to relative path templates, each containing `{id}` exactly once. Unknown kinds, templates without `{id}` and templates that cannot yield a valid workspace path SHALL fail planning and every sync command that reads the workspace. Adopt, pull and release SHALL preserve `layout` when rewriting the manifest.

#### Scenario: Template without placeholder
- **WHEN** the layout maps `automation` to `automations/all.json`
- **THEN** sync fails with `config_error` naming the template, without contacting HA

#### Scenario: Pull keeps the layout
- **GIVEN** a manifest with a layout
- **WHEN** the user pulls HA-only drift for an owned entry
- **THEN** the rewritten manifest still contains the same layout

### Requirement: Prune owned IDs removed from the workspace
`hactl sync plan` SHALL plan every ID with an accepted baseline in the current enrollment but no manifest entry, after the manifest entries. It SHALL propose a delete when HA still matches the baseline, plan as converged without a write when HA confirms absence, and block when HA changed the resource since the baseline or is unavailable. A blocked prune SHALL name restoring the entry and `sync pull`, or `sync release`.

#### Scenario: Entry removed from the workspace
- **GIVEN** an owned automation whose baseline matches HA
- **WHEN** the user removes its manifest entry and body file and plans
- **THEN** the plan proposes deleting it, and the approved apply deletes it with a private preimage and verifies it is absent

#### Scenario: Changed in HA since the baseline
- **GIVEN** an owned script edited in HA after its baseline was recorded
- **WHEN** the user removes its manifest entry and plans
- **THEN** the plan reports it divergent and blocked and proposes no delete

#### Scenario: Already gone from HA
- **GIVEN** an owned helper that HA no longer has
- **WHEN** the user removes its manifest entry and plans
- **THEN** the plan reports it converged and the approved apply sends no delete

#### Scenario: Fresh enrollment
- **GIVEN** a newly enrolled workspace without baselines
- **WHEN** HA has resources the manifest does not list
- **THEN** the plan does not mention them and proposes no delete

### Requirement: Pruning forgets ownership
After a verified prune, or an approved converged prune whose absence is rechecked, sync SHALL remove the ID's baseline so the current enrollment no longer owns it. Recovery after an interrupted apply SHALL apply the same rule to verified prunes. Adding a manifest entry for a pruned ID afterwards SHALL plan as a new entry.

#### Scenario: Plan after a prune
- **GIVEN** an approved apply verified a prune
- **WHEN** the user plans again
- **THEN** the plan does not mention that ID

#### Scenario: Interrupted prune
- **WHEN** an apply is interrupted after dispatching a prune and recovery verifies the resource is absent
- **THEN** the baseline is removed and the next plan does not mention that ID

### Requirement: Pruned items stand out in review
Plan review and `sync plan --summary` SHALL mark each pruned item with `pruned: true`. A pruned item's field changes SHALL show only the live side.

#### Scenario: Summarize a prune
- **GIVEN** an owned dashboard whose manifest entry was removed
- **WHEN** the user runs `hactl sync plan --summary`
- **THEN** its line has operation `delete` and `pruned: true`

### Requirement: Release an owned ID
`hactl sync release <kind> <id>` SHALL stop managing an ID without contacting or changing HA. It SHALL remove the ID's manifest entry, its body file or component directory, and its baseline, preserving `layout`, with the same interruption recovery as adopt and pull. It SHALL release a baselined ID without an entry, and fail with `not_found` when the ID has neither.

#### Scenario: Hand a config back to the UI
- **GIVEN** an owned automation whose local body matches its baseline
- **WHEN** the user runs `hactl sync release automation evening_lights`
- **THEN** the entry, file and baseline are removed, HA is not contacted, and the next plan does not mention it

#### Scenario: Release after a blocked prune
- **GIVEN** a prune blocked because HA changed the resource
- **WHEN** the user releases the ID
- **THEN** its baseline is removed and the resource stays in HA unmanaged

### Requirement: Release keeps unapplied local changes
`hactl sync release` SHALL fail with `conflict` and change nothing when the entry's local body differs from its baseline. An entry without a baseline SHALL be released without that check.

#### Scenario: Unapplied local edit
- **GIVEN** an owned script whose local body differs from its baseline
- **WHEN** the user releases it
- **THEN** release fails with `conflict` and the entry, file and baseline are unchanged

### Requirement: Enrolled dashboard ownership
The sync workflow SHALL support a `dashboard` kind keyed by exact URL path, delegating lookup, evidence, comparison, reference checks, creates, saves and deletes to the standalone dashboard adapter, under the enrolled target, plan approval and private preimage rules. YAML-mode and unreadable dashboards, and any dashboard in recovery mode, SHALL be unavailable. An unlisted dashboard SHALL count as confirmed absent, and deletes SHALL follow the pruning rule.

#### Scenario: YAML-mode dashboard
- **WHEN** an owned dashboard is in YAML mode
- **THEN** sync reports it unavailable and sends no save

#### Scenario: Storage dashboard without a body
- **WHEN** HA confirms an owned storage dashboard has no saved body
- **THEN** sync distinguishes it from a missing dashboard and may propose a first save guarded by its hash

#### Scenario: Body removed in HA
- **WHEN** an owned dashboard is still listed but its body disappears from HA
- **THEN** sync reports it and neither pulls a deletion nor removes the entry

#### Scenario: New owned dashboard
- **GIVEN** a new manifest entry names an unlisted URL path that no panel uses
- **WHEN** the user plans and applies
- **THEN** the approved plan creates the dashboard with its metadata and body and verifies both

#### Scenario: Path served by a panel
- **WHEN** a new owned dashboard's URL path is served by a built-in panel or YAML-mode dashboard
- **THEN** the plan reports a conflict and proposes no create

#### Scenario: Owned dashboard deleted in HA
- **WHEN** an owned dashboard disappears from HA's list and the user pulls it with `--accept-deletion`
- **THEN** sync removes its entry and body file and its baseline without changing HA

#### Scenario: Approved prune
- **GIVEN** an owned, baselined dashboard's entry is removed from the manifest
- **WHEN** the approved plan is applied
- **THEN** sync backs it up as a private preimage, deletes it and verifies it is no longer listed

### Requirement: Remove omitted component files
When an owned component's desired tree omits files that are still live, and the outcome is local-only, the plan SHALL propose an update that removes them, listing them under `removed`. Apply SHALL back up their bytes in the private preimage before the write, remove them under the live-hash guard after moving new files into place, and verify the final manifest by read-back.

#### Scenario: Module dropped locally
- **GIVEN** an owned component whose live tree matches its baseline
- **WHEN** the user deletes `legacy.py` from the workspace folder, plans and applies
- **THEN** the plan lists `legacy.py` under `removed`, and apply removes it on the instance and verifies the manifest

#### Scenario: File edited in HA
- **GIVEN** an owned component file edited on the instance after the baseline
- **WHEN** the workspace folder omits that file
- **THEN** the plan reports the component divergent and removes nothing

### Requirement: Prune a whole component
A baselined custom component without a manifest entry SHALL follow the pruning rule: when its live tree matches the baseline, the plan SHALL propose deleting `custom_components/<domain>`, and apply SHALL back up every file, remove the folder including runtime caches, verify confirmed absence and mark the operation `restartRequired`.

#### Scenario: Retire a component
- **GIVEN** an owned component that no integration entry uses
- **WHEN** the user removes its manifest entry and folder, plans and applies
- **THEN** the folder is removed on the instance, its absence is verified and the journal marks a restart as required

### Requirement: Component prunes require no integration entry
A component prune SHALL be blocked while HA lists an integration entry for that domain, naming `hactl integration delete <entry-id>`, and apply SHALL recheck immediately before dispatch, failing with `conflict`. Setup through YAML configuration is not detected and SHALL be stated in the help.

#### Scenario: Component still configured
- **GIVEN** an owned component with an integration entry in HA
- **WHEN** the user removes its manifest entry and plans
- **THEN** the plan reports it blocked, naming the entry and `hactl integration delete`

#### Scenario: Entry added after the plan
- **WHEN** an integration entry for the domain appears between plan and apply
- **THEN** apply fails with `conflict` and removes nothing

### Requirement: Recover component removals
An unverified component write SHALL report each written and removed file as verified, unknown or untouched, keep the baseline unless the final manifest verifies, and leave the plan's later operations unattempted.

#### Scenario: Connection lost while removing
- **WHEN** the SSH session ends after some files were removed
- **THEN** apply fails, the journal names the removed files as verified or unknown, and the baseline does not advance

### Requirement: Component deletions in HA are not imported
A component whose manifest entry remains but whose folder HA no longer has SHALL plan as divergent and blocked, and `sync pull --accept-deletion` SHALL stay refused for components. A manifest entry whose folder is missing locally SHALL fail planning like any missing body.

#### Scenario: Folder removed on the instance
- **GIVEN** an owned component whose manifest entry remains
- **WHEN** HA no longer has its folder
- **THEN** the plan reports it divergent and sync neither recreates nor imports the deletion
