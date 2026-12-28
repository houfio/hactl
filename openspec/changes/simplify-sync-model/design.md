# Design

## Context

`planPush` plans every file and treats any difference between the live hash and the lock as a conflict, also when the file still matches the lock. `classify` in `status.ts` maps the three hashes to one word, pull has its own list of actions, and push uses the operations of `apply`. Pull and push print one shape for a preview and another after running. See proposal.md for why this needs to change.

## Goals / Non-Goals

**Goals:** One rule per combination of sides, which status, pull and push share:

| Local | Remote | Pull | Push |
|---|---|---|---|
| changed | - | skip | send |
| - | changed | fetch | skip |
| changed | changed, other result | skip | refuse |
| changed | changed, same result | record | record |

**Non-Goals:** Merging documents, changing the lock, relaxing the checks around a write, tracking which side is newer.

## Decisions

1. **One function describes both sides.** It returns `local`, `remote` and `same` from the base, local and live hashes, plus a rename. Status prints it, pull and push decide from it. Separate decisions in each command are how the current differences came about.
2. **Push decides after the live read and before planning.** An item that changed only in HA is not prepared, validated or written, so its state cannot fail the batch. The live reads already happen for every item, so this costs no extra request.
3. **Skipped items still count as users of what a push deletes.** Their references come from the live document, prepared through the existing kind hook. Without this, a push could delete a helper that an automation edited in HA still uses.
4. **`--force` includes items that changed only in HA.** It keeps its meaning: HA ends up like the files. It is also how a workspace restores a new instance.
5. **Named items follow the same push rule.** Naming an item that changed only in HA gives a `skip` row, as there is nothing to send. Pull keeps refusing a named item with local edits, because the user asked for something that would lose them.
6. **Two fields instead of better words.** `local` and `remote` with `added`, `modified` and `deleted` need no table to read. `same` covers the cases where only the lock is behind. A word like `conflict` would repeat what two filled fields already say, so only a push preview marks what it would refuse.
7. **`operation` is the shared word.** `apply` already uses it. Pull's `replace`, `remove` and `header` become `update`, `delete` and `update`. The command says which side changes.
8. **`restartRequired` moves to the row that needs it.** A list then suffices as the result, and the user sees which item causes the restart.
9. **A kind alone never means every item in HA.** It selects tracked items and files. For pull without any tracked item of that kind, failing with a hint is clearer than an empty list, as the user probably wants to start tracking some.

## Risks / Trade-offs

- [Drift no longer stops a push, for example in automation] → Every skipped item is in the result with `remote`, and `sync status` lists it. Help recommends `--force` where files must win.
- [Scripts break] → All output changes at once instead of over several releases. The error for an unknown option or shape does not hide this, so the release notes need the mapping from old to new words.
- [A kind alone on push can delete several items] → Same rule as a push without a target, limited to one kind. Help and the preview show it.
- [References of a skipped item come from HA, not from its file] → That is the version that keeps running after the push.
