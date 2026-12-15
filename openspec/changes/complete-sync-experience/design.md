# Design

## Context

`src/sync/plan.ts` treats conflicts as failed push preconditions, not as drift. A remote-only edit blocks a push but is normally safe to pull. `previewPush` omits refresh and unlock steps. `pullItem` currently decides and writes together, and `syncPull` saves the lock once at the end. `writeJsonFile` atomically replaces one JSON file; it does not serialize competing readers and writers.

## Goals / Non-Goals

Answer three separate questions: what changed, what would a direction do, and how can I safely stop managing an item? Keep v1 canonical hashes, entity identity, command-specific errors and verified dependency ordering. No remote inventory, Git operations, automatic merging, offline status, new lock schema, transactional claims or standalone apply redesign.

## Decisions

### Compare facts, not commands

Reuse the file/lock union from push, the registry order and `locate`. Select targets before HA or SSH work. Validate kind, ID, paths and lock first. Status is a live observation, not a push validation pass: do not run reference checks, config validation, component downloads or apply preflight merely to classify a row. Fail closed on unreadable inputs, unverifiable live forms or transport errors; never map errors to absence.

Compute local and remote equality to the base and to each other. Check stable-ID moves first, then presence, then content. `conflict` in status means two incompatible changes, while push can refuse even a remote-only edit. For example:

| Observation | Status | Bare pull | Push |
| --- | --- | --- | --- |
| File at base, HA edited | `remote_modified` | Replace | Conflict |
| Edited identically | `converged` | Refresh lock | Refresh lock |
| File without lock matches HA | `untracked_match` | Ignore | Adopt |
| File without lock differs from HA | `takeover` | Ignore | Conflict |
| Locked file missing, HA at base | `local_deleted` | Restore | Delete or refuse protected record |
| Both gone | `converged_deleted` | Unlock | Unlock |

Status does not imply pushability. `[]` from push preview means no HA writes, not necessarily no lock updates. No new generic reconciliation engine: share facts and a pure classifier, keep operation-specific policies separate.

### One file form, including offline

Separate local canonicalization from live validation in typed kind hooks. Share existing editor normalization, helper defaults, dashboard form and full-record registry filling. `prepareRegistry` merges with live data for standalone apply; sync first clears omitted fields. Do not fabricate an HA session to compute a local hash. Hash component manifests, not YAML or the wrapper object. Keep actual file fingerprints separate for detecting late changes, including byte-only edits.

### Preview pull with the executor's decisions

Factor per-item planning out of `pullItem`, including header comparison without writing. Convert the component hook to expose a manifest decision and defer verified tree transfer to execution. Use the same decisions for preview and execution, maintaining an in-memory projected lock and path occupancy for earlier steps. Preserve original targeted and batch success shapes. A preview lists actual file effects, not the existing `pulled` list, which includes unchanged items. Both absent means `lock`, not a fictitious file removal. Matching files with only a stale header get `header`; never rewrite the body. A preview is a point-in-time estimate, not a saved plan.

### Ownership, deletion and force

Keep one existing batch override, not a second adoption command. A differing unlocked counterpart needs explicit `push --force` after review of the **whole** batch. No force is needed to establish a matching lock. Never bypass preflight, unsupported operations, rename collisions, protected records or changes since planning. Preserve same-push deferred entity resolution: an expected newly created entity is checked afresh, not treated as a pre-existing takeover.

`forget` removes both sources of future intent. Removing only the binding would leave a new push candidate, the same pitfall documented for [Terraform state rm](https://developer.hashicorp.com/terraform/cli/commands/state/rm). First verify the entire target, then atomically persist the lock without it, recheck the path and remove it. If interrupted after unlocking, preserve remaining data and advise moving the now-untracked path outside managed folders before pushing. Never remove the path first: a crash could turn forgetting into a live delete. Do not recursively erase a component in place: detach it by same-filesystem rename outside managed folders before cleanup. Report any leftover staging path.

Version 1 cannot distinguish comments, formatting or ignored bytecode from the original. Explicitly warn about their removal and document the preserve-copy workflow: move the path outside managed folders, then forget the missing path **before** any push. Refuse unsafe files, links and invalid content even with force. Do not infer safety from a read failure.

### Concurrent writers and interruptions

Use exclusive creation of a transient workspace writer guard at the workspace root, separate from the versioned lock. Hold it across planning, execution and checkpoints. Record an owner identifier and release only one's own guard in `finally`. Never automatically steal based on age or PID; explain how to confirm the writer stopped, inspect partial work and remove only the stale guard. Read-only commands check for contention without creating a file; reject observed changes to the lock during comparison. A guard coordinates cooperating processes, not editors, old binaries or other checkouts.

Recheck each affected path and the expected lock snapshot before committing changes. For push, bypass read caches and compare live presence, stable identity and canonical content to the **planned live snapshot**, not the old lock. Preserve stronger component-side checks. Revalidate refresh and unlock decisions before recording them. Use exclusive destination creation for renames, never treat permission errors as absence. Stage replacements outside managed folders, preserve existing byte, mode and redaction rules, and checkpoint changed pull entries per item. Do not overwrite unrelated lock edits.

| Failure window | Recovery |
| --- | --- |
| HA reply lost or verification failed | Preserve last verified lock, identify uncertain item, inspect status and HA before retry. Never automatically retry a create. |
| HA assigned a different ID | Keep existing stop-and-rename instructions; status does not discover arbitrary HA IDs. |
| File installed, checkpoint failed | Stop, identify both paths if renamed. Matching content can refresh its lock; resolve occupied destinations manually before retrying. |
| Partial rename or component replacement | Preserve recoverable bytes, report remaining paths, never overwrite a collision on retry. |

## Risks / Trade-offs

- **Last-read race:** HA Core's [editor POST/DELETE handlers](https://github.com/home-assistant/core/blob/813702cd5677d9cd2950f362ff0245f32dc897fb/homeassistant/components/config/view.py#L104-L173) and [entity update handler](https://github.com/home-assistant/core/blob/813702cd5677d9cd2950f362ff0245f32dc897fb/homeassistant/components/config/entity_registry.py#L181-L287) do not expose a shared expected-version condition. Fresh reads narrow the race but cannot guarantee atomicity. Do not claim rollback across HA and disk.
- **Cost:** Extra live checks and per-item lock writes add latency. Scope remote reads, skip unchanged lock writes and measure request counts in representative batches rather than adding caches.
- **Comparison limits:** Redacted exports may not match their live hashes. Treat them as differences, never silently bless, force or print sensitive content. Version 1 also does not bind a workspace to an instance; verify the selected context before pushing.

## Migration Plan

Land comparison and commands, then guarded execution and the takeover policy, with focused tests at each step. Update help, README and release notes together. Existing automation relying on takeover must inspect status and preview before authorizing a forced batch; do not add force globally. Keep earlier clients off the workspace during writes. Rollback requires no lock migration but restores implicit takeover and removes guard awareness.
