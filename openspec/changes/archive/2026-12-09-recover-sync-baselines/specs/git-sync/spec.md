# Spec Delta

## MODIFIED Requirements

### Requirement: Adopt and pull explicit resources
`hactl sync adopt <kind> <id>` SHALL add a selected live body without overwriting a local entry or file, except as allowed by `--overwrite`. `hactl sync pull <kind> <id>` SHALL reread and import only selected HA-only drift without replacing local edits or adopting implicitly. Pulling an HA deletion SHALL require `--accept-deletion`. Neither command SHALL mutate HA or invoke Git.

#### Scenario: API-visible host edit
- **GIVEN** an enrolled resource's local body matches its baseline
- **WHEN** a backing-file edit changes the editor API result and the user pulls it
- **THEN** the intended local body and accepted baseline are updated without changing HA

### Requirement: Three-way plan
`hactl sync plan` SHALL report unchanged, local-only, HA-only, converged, divergent and unavailable outcomes for explicitly owned IDs. It SHALL compare baseline, desired and live state with versioned semantic fingerprints in storage-normalized form and explicit absence. Existing bodies without baselines SHALL follow the unbaselined entry rule. New owned IDs with confirmed absence MAY propose a create if supported.

#### Scenario: Singular automation body
- **GIVEN** the local body uses `trigger` and `action` without an `id`
- **WHEN** HA adds `id` and stores semantically matching plural fields
- **THEN** the planner does not report drift

#### Scenario: Independent convergence
- **WHEN** local and HA changes produce the same semantic value
- **THEN** the plan reports convergence and proposes no HA write

### Requirement: Plan-bound guarded apply
`hactl sync apply <plan-id> --approve <plan-id>` SHALL require matching IDs. Before writes, apply SHALL check enrollment, target, input digest, references and all write preconditions. Divergent, unavailable or unbaselined existing entries that differ from HA SHALL block apply; HA-only entries SHALL remain untouched. An approved converged entry MAY advance or record its baseline after rechecking both sides without a write.

#### Scenario: Approval for another plan
- **WHEN** the supplied approval ID does not match the plan ID
- **THEN** apply refuses without an HA write

## ADDED Requirements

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
