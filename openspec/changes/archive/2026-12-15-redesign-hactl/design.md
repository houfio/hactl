# Design

## Context

See proposal.md for motivation and specs/cli/spec.md for acceptance criteria. The current 17 root routes expand to 40 help pages including root and groups. In plain output root occupies 98 lines, `get` 69, `apply` 121 and `sync push` 75. `apply entity --help` repeats the generic page. Shortening descriptions alone cannot fix the expanded usage block or select a resource.

`src/kinds/kind.ts` builds Stricli commands and prints results while defining resources. `src/kinds/index.ts` widens kind names to strings and formats tables. `src/apply/apply.ts` already shares plan, preview and verified commit with sync, but also handles CLI input and output. `src/commands/sync.ts` combines documentation, disk formats and both reconciliation directions. `tests/helpers.ts` exercises the real app against fake transports; retain that coverage while adding direct operation tests.

## Goals / Non-Goals

- Make it possible to exercise get, apply, pull and push without a CLI process. Keep the same transport, normalization, validation and read-back behaviour.
- Make it possible to document a new kind in its definition without editing a table, command switch or separate manual.
- Preserve the distinction between what HA stores and what it runs. Keep plural collection routes (`get automations`) and singular targets (`apply automation`). Renaming them would break scripts without solving ID confusion.
- Do not build layers for their own sake, a public library, a general schema language, a second parser or a new synchronization protocol.

## Decisions

### 1. Move the process boundary, not the whole tree

```text
CLI routes -> typed operations -> kind capabilities -> HA and local adapters
     |             |                      |
     +-------------+----------------------+--> shared values and errors
```

`src/cli` owns argument parsing, terminal output, error presentation, signals and process construction. `src/commands` binds routes to functions. Extract operations by responsibility, not one class per command. A short command can bind directly to an existing operation. Keep `src/ha` responsible for protocol details and `src/local` for context selection and persistence. Move shared errors and only the primitives needed below the CLI into defining modules, importing directly. Preserve message, code and optional hint as data; format them once. Do not replace `HactlContext` with another universal interface.

Construct narrow dependencies at the boundary: session/read access for queries, SSH only where needed, workspace root for sync, clock/cancellation for time-based operations. Retain pre-connection argument checks and active-token scrubbing before authenticated work. Finite operations return typed values. Streams emit typed events or lines to a sink with cancellation, not a buffered result; preserve EPIPE, interrupt, partial output and socket cleanup. Keep release binary detection, platform selection and terminal handling outside operations.

### 2. Use the registry for facts, not rendering

Make `defineKind` preserve literal names and the relationship between input, supported operations and sync. Keep a readonly tuple checked against the common contract rather than an annotated `Kind[]`. Derive validated name unions and lookup maps; test negative cases such as applying a service or syncing an integration. Keep generic type erasure at the registry boundary, not in consumers. Validate duplicate names and route collisions before a lookup can silently replace an entry.

Move `buildGet`'s route construction to the CLI and its list/one/count pipeline to an operation. Preserve the fast exact-ID path, filtering, limit before enrichment, count without enrichment and SSH-only reads. Use a typed factory closure to keep each kind's flag and item types paired. Store kind-specific input notes, example data, ID source and exceptional effects next to the matching kind hooks. Derive operation support, input mode, SSH, plural and ordering from existing facts; derive flag spellings/defaults from the same definitions used to parse. Keep narrative guidance handwritten. Do not infer editable fields from read results.

### 3. Preserve one write pipeline and two policies

Retain `planApply`, `previewPlan` and `commitPlan` as the shared boundary. Separate CLI file/stdin/dir decoding from domain planning. Share config and reference rejection rules without changing error precedence: sync checks batch conflicts, then validation across the batch, then references; direct apply has its own hash guard. Keep registry patch versus full-record preparation in kind hooks. Do not turn sync into repeated CLI invocations.

Extract `src/sync` in dependency order:

| Responsibility | Invariants |
| --- | --- |
| Workspace and lock | Current directory only; validate paths and inputs before HA; same v1 hashes, order, registry IDs and persistence. |
| Serialization and pull | Preserve YAML string quoting, generated headers, matching files, rename tracking, local edits and targeted conflict versus bulk skip. |
| Push planning | Resolve removals, combine live and provided references, plan all inputs, then order writes and reverse deletes. Keep scan order for first failures. |
| Preview and execution | Consume the same ordered plan. Only execution can persist changes. Stop at first failure and retain completed progress. |

Replace `remove`, `alreadyGone`, `pending` and optional `plan` combinations with discriminated steps: write, delete, deferred write, refresh lock, remove lock entry. Retain validation results even for no-ops. A deferred write carries the input and reference context needed to plan again after earlier creates. Verify the ready plan before committing; preserve assigned-ID recovery, restart aggregation and progress reporting. Lock-only steps do not appear as writes. Preserve existing checkpoints rather than saving only at the end.

The apply spec describes comparison immediately before writing; the implementation compares the planned live hash and bypasses mismatch on a no-op. Characterize this distinction explicitly. Do not claim atomic compare-and-swap or silently change conflict timing in a structural change. A stronger guard or different no-op policy needs a separate decision with concurrent-edit tests.

### 4. Own the help layout, retain Stricli parsing

Stricli 1.3 exposes route entries, parameters and integration flags with route scan results. Its required-only usage option shortens lines but does not provide task grouping or contextual positional help. Use a help integration for explicit help and the same renderer for bare groups. Use the resolved route and the explicit `apply <kind>` help form, not a global search through raw values. Respect `--`, flag values, existing version handling, hidden help and invalid command exits. Prove this with root, group and contextual cases before converting all pages. Avoid patching library internals or replacing the parser.

Render summary, concise syntax, effects/prerequisites, examples, options, output, failures and related IDs in that order, omitting empty sections. Wrap prose and align option columns at 80 columns; use continuations for long shell examples. Root setup precedes the task index. Keep output exceptions, environment selection, redaction limits, exit codes and generated error meanings after the index. Never make a README or network access necessary. Keep concrete `--no-ssh` semantics distinct from generated boolean negations.

**Root, before (excerpt):**

```text
USAGE
  hactl ctx list|use|set|delete|token-set|verify ...
  hactl get entities|devices|areas|floors|labels|services|integrations|repairs|...
  ...
Error codes:
  ...
To get started:
```

**Root, proposed opening:**

```text
hactl <command> [options] - Manage Home Assistant

Connect a Home Assistant OS instance
  hactl ctx set home --url https://ha.example.com --install haos
  hactl ctx token-set home
  hactl ctx use home
  hactl ctx verify
  For containers and profile selection: hactl ctx --help

Explore (read only)       overview, search, get, related
Troubleshoot (read only)  history, logbook, traces, watch, logs, template, check
Change the instance       call, apply, sync push, restart
Manage locally            ctx, sync pull, upgrade

Some services only return data. Preview call, apply or sync push with --dry-run.
Use hactl <command> --help for examples and options.
```

**`apply entity --help`, before:** generic `hactl apply [--file path|-] [--dir path] ... <kind> <id>` followed by every kind, starting with editor configs.

**Proposed opening:**

```text
Update entity registry metadata. Use the id from hactl get entities.
  hactl apply entity <id> --file <path|-> [options]
  hactl apply entity <id> --delete [options]

Only orphaned entries can be deleted. This command cannot create an entity.

Preview a rename of the display name
  printf 'name: Desk lamp\n' | hactl apply entity light.desk --file - --dry-run

Omitted fields stay unchanged. Use null to clear a nullable field.
```

**`sync push --help`, before:** workspace layout first, then `hactl sync push` followed by `hactl sync push --dry-run` near the end.

**Proposed opening:**

```text
Apply the current directory to Home Assistant. Earlier writes can survive a failure.
  hactl sync push [options]

Review changes first
  hactl sync push --dry-run

An unlocked file can overwrite a live item. A missing locked file can delete
one. Registry files replace fields; unlike apply, omission clears a field.
```

Use prose hints that specify the original input mode rather than interpolating untrusted shell values. For example, replace `Preview it again with hactl apply automation evening_lights --dry-run` with `Repeat with the same --file input and --dry-run, omitting --if-hash.` For stdin, say to pipe the input again.

### 5. Route-by-route editorial scope

| Routes | What users must be able to decide |
| --- | --- |
| `ctx`, `list`, `use`, `set`, `token-set`, `verify`, `delete` | Which context wins, what is stored locally, which install fields are required, how to verify without changing HA. |
| `overview`, `search`, `related` | Start broad, find supported kinds, pass the right ID to the next command. |
| `get`, `entities`, `devices`, `areas`, `floors`, `labels` | List versus exact ID, count/limit, inherited area versus direct labels, registry-only entries, diagnostic access. |
| `get services`, `integrations`, `repairs` | Distinguish service, entry and issue IDs, filters and supported follow-up actions. |
| `get automations`, `scripts`, `scenes`, `helpers`, `dashboards`, `components` | Identify editable items, config versus runtime IDs, omitted fields, URL paths, domain, hashes, admin and SSH needs. |
| `call`, `template` | Target expansion versus list filters, response versus changed states, stdin and text versus JSON. |
| `history`, `logbook`, `traces` | Choose states, activity or runs; explain windows, limits, context and run IDs. |
| `watch`, `logs` | Choose event stream or log source; show bounded examples, termination and partial output. |
| `check`, `restart`, `upgrade` | Distinguish validation, restarting HA and replacing the local binary; show prerequisites and next steps. |
| `apply` and each writable kind | Input shape, merge versus replacement, deletes, validation, reference issues, hash source, verified result and exact restart field. |
| `sync`, `pull`, `push` | Start a workspace, pin context, handle sensitive exports, ownership, deletes, renames, conflicts, force and interrupted pushes. |

## Risks / Trade-offs

- Help gets shorter by losing information -> test obligations by route and field, not whole paragraphs. Keep sync group conflict guidance and check follow-up commands required by existing specs.
- Extra types make extension harder -> prove representative read-only, file, delete-only and directory kinds before migrating all; reject a second metadata registry.
- Extracting shared validators changes failure order -> compare mocked request and mutation traces as well as stdout, stderr and lock fixtures.
- Redirected output and standalone builds diverge -> exercise the actual entry point and built artifact, not just injected commands.

## Migration Plan

Land each numbered task group green on main. First characterize behaviour, then move internal boundaries, then switch help rendering and wording. No data migration, compatibility aliases or dual write paths. Revert a regressing code slice independently; never roll back a live workspace or HA data as part of a code rollback. Keep implementation and eventual OpenSpec archival in separate commits.
