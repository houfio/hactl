# Design

## Context

`sync/push.ts` reads every candidate before `planPush`. The planner already includes
no-ops in its checks, but `previewPush` hides refresh and unlock steps. Planning
stops at the first error. `operations/documents.ts` reads stored editor and dashboard
bodies; `apply/store.ts` skips Jinja. Packages preserve tagged YAML bytes and expose
no write-time references. The present deployed check deliberately excludes SSH.

## Goals / Non-Goals

**Goals:** Share one interpretation of files, planned providers and validation.
Make the scope of each answer explicit. Keep single-item deployment independent.

**Non-Goals:** No template execution, package loader, dependency deployment,
Git integration, backup handling, data migration or new write bypass.

## Decisions

### Select before reading

Resolve project settings, safe root, writer exclusion and the shared version-1
lock as today. Use an explicit all-or-one selection. For all, inventory the union
of files and locked paths. For one, use pull's kind/ID validation, canonical path,
registry identity and exact lock entry. Do not filter a complete scan afterwards:
that would parse unrelated broken files and could require unrelated SSH access.
An absent root remains an error. A present new file may start a lock; absence of
both file and entry never means delete.

Use the same planned steps, conflict rules, input snapshots, pre-write live
rechecks, read-back and checkpoints. Preserve the entire lock when updating a
selected entry. Scope also limits deferred entity providers. A targeted deletion
is not a reverse dependency audit: direct users to the full workspace check.

### Share preflight, not preview output

Extract the existing read-only candidate load and preparation behind both callers.
Use typed results for valid, invalid and blocked candidates; never pass an invalid
plan to execution. Push keeps its current fail-fast semantics. Check accumulates
independent document errors, native validator paths and conflicts, including
unchanged documents. Keep structural workspace errors, unsafe paths, observed
writers, transport failures and denied reads fatal rather than classifying them
as content errors. Never call the writer or initialize a workspace from check.

1. Parse all inputs with existing kind readers. Retain the canonical file and
   document path; use `$` for file-wide issues. Keep diagnostic messages bounded
   and exclude values, raw bodies, credentials and unsafe parser excerpts.
2. Resolve identity, removals, protections and proposed providers. Build the
   same overlay as push, including registry-only entities and lazy statistic
   lookups. Invalid providers cannot satisfy dependents: defer affected checks
   with `invalid_provider` and keep the provider error. Use stable diagnostics
   for candidates blocked by earlier errors, not cascades of invented misses.
3. Validate independent inputs. Reuse editor `validate_config` for supported
   blocks; do not submit scenes or local package bytes to deployed `check_config`.
   Distinguish `requires_deployment` (e.g. package activation) from invalidity.
   Reuse structured literal checks only on request. Do not promote inferred
   package-created entities or static Jinja evidence to live targets.
4. Return the complete report or format strict failures through the existing
   CLI error channel. CI needing structured findings can consume the non-strict
   report; strict mode preserves empty stdout on failure.

This is HA-assisted validation, not an offline linter. Select the same HA and SSH
prerequisites as the checked kinds. Never require deployed YAML to be valid merely
to inspect a proposed fix.

### Keep source selection separate from evidence

Use kind-owned hooks for document extraction and package reads. Feed the shared
inspector source metadata (kind, canonical ID, optional file, path and line map).
The workspace adapter reads local managed files without resolving a profile,
including unlocked additions and excluding deleted consumers. Respect lock and
path safety; reject malformed selected documents. Don't index arbitrary component
code. Deployed lookup keeps the existing API inventory and supplements it with
the supported package layout when SSH is configured. An unsupported layout is
a coverage omission, not a swallowed SSH error. Do not widen `search --config`
or deployed `check --references`.

Reuse the bounded YAML document parser and node ranges instead of converting
package source to plain JSON and losing tags and locations. Recognize structured
references in supported automation, script, scene and template sections through
kind rules. Do not treat arbitrary integration keys as entities. Treat opaque
tags, aliases without reliable locations and unsupported sections as coverage
limitations. Never dereference includes or secrets. Report workspace-relative
paths or `packages/<id>.yaml`, not absolute machine paths.

### Separate static evidence from validation

Use a bounded, quote-aware recognizer for Jinja expression and statement regions,
not a substring search. Ignore comments, raw sections and strings containing code.
Accept an exact quoted ID as the complete first argument of a recognized call
or a direct literal state access. Reject computed arguments, shadowed or ambiguous
forms; count unsupported or dynamic expressions and record locations without
source snippets. Map line offsets only where reliable, including YAML block
scalars. Preserve dashboard statistic typing, scene keys and literal exclusions.
Deduplicate identical evidence and sort after merging sources.

`related --references` reports evidence, not validity. Even a literal template
argument may intentionally tolerate an absent entity. Keep template and package
discoveries advisory for writes. In workspace reports, separately inspect
structured package consumers against the intended inventory. A missing target
with a plausible provider in package source is deferred, never counted as live.
Validate required editor blocks and execution modes locally before relying on
HA's block-only validator. Prefer safe field diagnostics to raw parser errors.
Use registry assignment rules for local evidence. Track unresolved dependency
calls individually, not every expression with identifiers.

## Risks / Trade-offs

- A full report costs more than a targeted preview. Bound concurrency and reuse
  per-session reads; don't skip unchanged inputs or cache across invocations.
- Configuration can change after validation. Reports are snapshots, never tokens
  authorizing later writes. Push repeats its checks.
- A shared lock is still a common failure boundary. Isolate item content, not
  unsafe roots, invalid locks or competing writers.
- Static analysis cannot prove rename safety. Surface incomplete coverage even
  when there are matches and document unsupported sources.

## Migration Plan

Update callers of `related --references` to consume `.references` and evaluate
`.coverage`. No aliases or lock changes. Reverting the CLI restores the old
interface; it does not undo user-requested deployments.
