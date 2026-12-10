# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

### Requirement: Versioned workspace ownership
The canonical current workspace directory SHALL contain `hactl-sync.json`, a strict versioned manifest mapping owned supported resource IDs to relative body files. Automation, script and scene body files SHALL contain JSON objects. Sync SHALL reject duplicate identities or paths, unknown kinds, fields or versions, deletion entries and paths outside the workspace, including symlink escapes. Missing bodies SHALL NOT cause HA deletes; removed entries follow the pruning rule.

#### Scenario: Missing owned body
- **WHEN** a manifest entry names a body that is missing
- **THEN** planning fails without an HA write

#### Scenario: Deletion entry
- **WHEN** a manifest entry contains `delete: true`
- **THEN** sync fails with `config_error` without contacting HA

### Requirement: Adopt and pull explicit resources
`hactl sync adopt <kind> <id>` SHALL add a selected live body without overwriting a local entry or file, except as allowed by `--overwrite`. `hactl sync pull <kind> <id>` SHALL reread and import only selected HA-only drift without replacing local edits or adopting implicitly. Pulling an HA deletion SHALL require `--accept-deletion` and SHALL remove the entry, its body and its baseline. Neither command SHALL mutate HA or invoke Git.

#### Scenario: API-visible host edit
- **GIVEN** an enrolled resource's local body matches its baseline
- **WHEN** a backing-file edit changes the editor API result and the user pulls it
- **THEN** the intended local body and accepted baseline are updated without changing HA

### Requirement: Deletes require prior enrolled ownership
Sync SHALL delete only an ID with an accepted baseline in the current enrollment and no manifest entry, when the delete is shown and approved in the plan and HA still matches that baseline. No workspace input SHALL request a delete of an ID the current enrollment does not own.

#### Scenario: New tombstone
- **WHEN** a workspace adds a `delete: true` entry for any resource
- **THEN** sync fails with `config_error` and sends no DELETE

#### Scenario: Never-owned resource
- **WHEN** HA has a resource the current enrollment never owned and the manifest does not list it
- **THEN** sync proposes no delete and sends no DELETE

### Requirement: Refuse component deletions
Sync SHALL refuse missing owned directories, previously present trees now absent in HA, and plans that would remove live files, without inferring or silently reconciling a deletion. A baselined component without a manifest entry SHALL plan as blocked, naming `sync release`.

#### Scenario: Live file omitted
- **WHEN** the desired tree omits a file that is still present in HA
- **THEN** sync reports the change as unsupported and does not push it

#### Scenario: Component entry removed
- **GIVEN** an owned custom component
- **WHEN** the user removes its manifest entry and plans
- **THEN** the plan reports it blocked, naming `sync release`, and proposes no change on the instance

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

### Requirement: Manifest layout
`hactl-sync.json` MAY contain a `layout` object mapping sync kinds to relative path templates, each containing `{id}` exactly once. Unknown kinds, templates without `{id}` and templates that cannot yield a valid workspace path SHALL fail planning and every sync command that reads the workspace. Adopt, pull and release SHALL preserve `layout` when rewriting the manifest.

#### Scenario: Template without placeholder
- **WHEN** the layout maps `automation` to `automations/all.json`
- **THEN** sync fails with `config_error` naming the template, without contacting HA

#### Scenario: Pull keeps the layout
- **GIVEN** a manifest with a layout
- **WHEN** the user pulls HA-only drift for an owned entry
- **THEN** the rewritten manifest still contains the same layout

## REMOVED Requirements

### Requirement: Enrolled dashboard ownership and saves
**Reason**: Its tombstone scenarios no longer apply; the requirement is restated without them as "Enrolled dashboard ownership".
**Migration**: Remove a dashboard's manifest entry to propose its deletion.
