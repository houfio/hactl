# Design

## Context

P3 follows P1 and P2 so CLI changes can be tested against stable reference
semantics and request counts. `history.ts` currently uses the presence of a
period to route requests. `related.ts` gates reverse lookup on `--references`.
`apply.ts` registers options on the parent and filters child help by input type.
That makes an option disappear from help without necessarily rejecting it.

## Goals / Non-Goals

One spelling per mode. Retain every meaningful workflow, structured result,
filter and safety boundary. Do not change `check --workspace --references`,
`--dry-run --references`, `traces --summary`, `watch --until` or status defaults.
No implicit deployed scans, option aliases, new commands or custom parser.

## Decisions

- Validate explicit flags before setting defaults. In history, reject a supplied
  period with summary before selecting the existing hourly query internally.
  Share metric validation and Recorder handling. Leave raw history, calendar
  bounds, partial windows, coverage and sample limiting intact.
- In related, reject combined selectors first, then validate either reverse mode
  against the reference target set. Only native mode uses native kind parsing.
  Call the existing workspace reader directly, including for statistic IDs.
- Reuse P1's typed kind capabilities where possible; otherwise declare reference
  override support on the write capability. Use the same predicate for child
  help and execution before input loading, not a list of kind names in commands.
  Keep parent option placement and duplicate-option checks intact.
- Use Commander's option groups and the existing `page` formatter. Avoid
  mutating shared parent option objects differently for each child. Keep short
  pages compact. Use examples and usage lines to show mode choices, not a
  parallel guide or a separate help command.

## Risks / Trade-offs

Existing scripts using the redundant spellings will fail intentionally. Give
actionable replacement hints on stderr with empty stdout and exit 252. Check
all built-in cross-links, particularly statistic discovery and workspace help.
Keep the old forms only in negative tests and historical artifacts.

## Migration Plan

Drop `--period hour` when requesting `history --summary`, drop `--references`
when requesting `related --workspace`, and remove ineffective apply overrides.
No workspace, lock or profile migration. Roll back by reverting the CLI change
and restoring the corresponding invocation spellings.
