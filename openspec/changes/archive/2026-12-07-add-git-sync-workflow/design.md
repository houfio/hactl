# Design

## Context

Standalone `apply` and `rollback` edit one resource. Sync orchestrates multiple resources, but HA does not expose compare-and-swap or a transaction for these REST adapters.

## Decisions

**Standalone operations.** Use the same editor-config adapter as `get automations|scripts|scenes` and `apply`: export starts with a live read, review uses the same comparison and reference checks as `apply --dry-run`, and deployment uses the same guarded persistence operations. Enrollment, ownership, three-way baselines, plan approval and journals automate their coordination, not extra HA operations. Operators can separately run `hactl check` for YAML validation or `hactl call` for an HA-provided reload/restart service; sync runs neither.

**Workspace and enrollment.** Treat the current directory containing `hactl-sync.json` as the workspace; do not search parents or invoke Git. Use a strict versioned JSON manifest and relative JSON object bodies. Bind a private enrollment in the `sync/` state subfolder to the canonical workspace path and the exact locally resolved context and normalized URL. HA exposes no stable instance ID over its APIs, so nothing detects a different instance answering at the same URL; help says so, and replacing an instance requires `--replace`. Separate clones/worktrees enroll independently. `sync enroll <context> <url>` confirms the resolved context and normalized URL without overriding settings; changing that binding requires explicit `--replace` and clears its usable baseline/plan lineage, not its journal history. A repository can select an existing profile via `.hactl.json`, not grant approval to operate on it. Check name and URL before HA contact.

**Canonical comparisons and capability evidence.** Use `comparableConfigs` and `sameConfig` from `src/config-store.ts` as the starting point for one versioned semantic fingerprint per kind; normalize each side consistently, sort keys, preserve list order, and reject ambiguous inputs such as conflicting singular/plural keys. Separately bind preconditions to the exact stored canonical hash or confirmed absence; leave standalone `apply --if-hash` alone. Absence evidence is pinned to tested behavior: a 404 with the JSON body `{"message": "Resource not found"}` from `GET /api/config/<kind>/config/<id>` means no editor config; any other 404, such as the plain-text one for an unknown route, is unavailable. A DELETE of a missing config answers 400, so deletes rely on the preceding read. YAML-defined scripts and automations also read as missing, so creates additionally check live entities with `rejectYamlCollision` in `src/commands/config-refs.ts`. Never probe with a write. This is not an inventory of YAML packages.

| Workspace vs baseline | Live vs baseline | Plan |
| --- | --- | --- |
| Same | Same | No write |
| Changed | Same | Candidate write |
| Same | Changed | HA-only; explicit pull |
| Changed | Changed to same value | Converged; no write, eligible for approved baseline advance |
| Changed | Changed differently | Divergent; block apply |
| Any | Unavailable | Block apply |

An unbaselined existing config must be adopted; a new explicit create requires positively established absence. A deleted editor config can only be applied from a declaration with prior ownership recorded for this enrollment. A missing body is an error; removing an entry is not a deletion. Pull confirms local and live state; an acknowledged HA deletion records absence without sending an HA DELETE.

**Review and execution.** Plan outputs redacted JSON and a private opaque plan ID, not an actionable payload. Persist workspace/enrollment, byte digest covering manifest/bodies and deletion intent, fingerprint version, desired fingerprints, and exact live expectations. `sync apply <plan-id> --approve <plan-id>` approves that exact reviewed plan. Recompute the digest on the captured input to be written; do not reopen mutable inputs after approval checks. Preflight the whole plan and check known literal references using `src/commands/config-refs.ts`; this isn't a full schema or dependency graph. Recheck each resource immediately before dispatch, including collision checks for expected absence. Use a local target lock across sync instances, not a claim against other clients. Only matching API read-back verifies persistence, never runtime activation: HA may reload asynchronously, and the editor API reads and writes `automations.yaml`, `scripts.yaml` and `scenes.yaml` even when the configuration does not include them.

**Crash-safe recovery.** Atomically persist private state and fsync recovery records before transitions that depend on them. Journal an operation as in flight before sending a write, after persisting its preimage when needed. Persist verified outcomes before baseline advancement and reconcile interrupted bookkeeping idempotently. For adopt/pull, persist local intent before body or manifest changes; verify the new local state is complete before advancing baseline. On interruption, complete only demonstrably safe bookkeeping or block affected operations for repair; never overwrite new local edits to finish an intent. On ambiguous HA writes, reread; after process death, use the next approved apply's recovery step to reread in-flight entries before any further writes, and require a fresh plan. Journal inspection itself is local-only. A match establishes persistence, not who caused it. Stop after a failed or unresolved operation. Return the journal identifier in the normal stderr hint and keep stdout empty; a late conflict can follow earlier verified writes. Do not replay writes or auto-restore.

**Data handling.** Plans and journal records contain only the metadata needed to review and reconcile, not raw bodies. Secret-bearing preimages live separately in private sync state; exclude the active token and never advertise them as standalone rollback inputs. Adopt/pull write deployable bodies only when shared redaction leaves them unchanged. Review output is not a deployable export; heuristic redaction is not a guarantee that a body is safe to commit.

## Risks / Trade-offs

- Sync requires a trusted checkout that no one else writes to while hactl runs; it does not defend against concurrent writers swapping paths or symlinks.
- Client-side guards narrow but cannot eliminate the HA read/write race.
- API-visible changes to editor backing files can be detected; arbitrary files, includes and not-yet-exposed edits cannot.
- Fail closed on unverified API behavior; test positive absence and refusal cases on disposable supported HA versions.
