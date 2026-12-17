# Design

## Context

The root intro in `src/cli/app.ts` duplicates registered commands. `run` intercepts the first argument for extended help, ignoring trailing arguments. Commander adds implicit help commands below the root. `page()` puts examples and reference prose in a description that Commander wraps before appending options and children. `get` therefore shows both a capability table and a second list of the same kinds.

## Goals / Non-Goals

**Goals:** Make the installed version sufficient for a first-time user or agent. Keep a short path from intent to the right flags and a safe example. Keep operation-specific facts beside the operation.

**Non-Goals:** No full-tree dump, agent-only interface, implementation of a skill, runtime introspection of HA, or changes to what commands do. Do not move safety-critical guidance exclusively to parent pages.

## Decisions

1. **Render from the registered tree.** Reuse Commander summaries, argument and option metadata, plus minimal typed workflow/effect annotations at registration. Keep ordering, setup and global conventions in the root formatter. Expand mixed groups only as needed: show `sync` operations separately and distinguish `flow available`. State that `call` can also return data without making changes. Target roughly 55-60 lines rather than another hard root limit. Test coverage against registered paths, not a second command list.
2. **One navigation list per group.** Use Commander children for supported routes and the kind registry for capabilities, ID syntax and restrictions. Merge resource columns and summaries; use indented continuations for long notes. Retain the `apply` preview before its table. Move detailed workspace, lock and conflict guidance below the `sync` index, not out of help.
3. **Compose sections once.** Evolve `page()` to keep purpose, effect notice and examples together up front. Use Commander's argument/option formatting and append labelled reference blocks after it. Keep optional sections conditional, and generate shared write and sync guidance from existing helpers. Do not parse finished prose to reconstruct sections. Shorten long example IDs or move optional flags to separate examples; render example lines verbatim. Keep metavariables in syntax, not copyable commands.
4. **One error lookup.** Reuse the exhaustive typed `errorMeanings` registry in `src/cli/diagnostics.ts` and add actionable recovery where useful. Only the exact standalone `--errors` invocation succeeds. Reject mixed or retired switches in option position before dispatch, including before eager help/version exits. Respect `--` and guard required option values. Avoid raw token scans that reinterpret input data. Disable implicit help recursively, not legitimate IDs named `help`.
5. **Use long options only.** Configure Commander's help option as `--help` on every command, including generated children. Register version as `--version` only. Removing short names from help text alone would leave them callable. Inspect the full tree, including implicit options, and test actual rejections. Continue guarding retired switches when a required value is missing; keep `-` for stdin and `--` for literal arguments.
6. **Recover at the parser.** Use the command that reported the parse error and its registered parents to build a help hint. Do not interpolate argv into the path. Keep existing specific hints, spelling suggestions, error codes and exit conventions. Bare navigation groups remain offline; preserve missing-kind errors and untargeted pull semantics.

## Risks / Trade-offs

- Shorter pages can obscure consequential operations. Keep warnings before examples and existing command-specific tests for recovery, permissions, contextual IDs, previews and activation.
- Width checks alone miss wrapped examples. Compare authored invocations to the complete rendered example block and parse with inert handlers and offline dependency guards. No shell evaluation, redirection or live commands.
- More structure can become a parallel documentation system. Prefer shared formatting over new per-command schemas. Keep the README change to the renamed reference and strengthen the existing project rule rather than adding a duplicate.

## Discovery check

Use the built executable alone, no README, source, skills, credentials or HA access. Start each task at `--help`. Record the path, page count, output words, wrong turns, ID choice and whether the reader can identify effects and a safe next step. Aim for root plus one leaf, adding group pages for nested paths. Do not execute the proposed actions.

| Intent | Evidence to find |
| --- | --- |
| Identify installation and health | Active context, verification and overview |
| Find obsolete light references | Literal references versus text and templates |
| Explain an automation run | Logbook context, trace and runtime ID |
| Compare monthly consumption | Statistic discovery, monthly change rather than sum |
| Adopt an automation | Unmanaged status and targeted local pull preview |
| Prepare an automation edit | Editor ID, complete export, preview and guard |
| Resolve a sync conflict | Ownership, inspection and non-forced preview |
| Validate deployment | Strict reference checks versus runtime activation |

Report any unaided-agent trial separately from deterministic checks; do not claim an independent agent run based on page inspection. Use residual workflow gaps, not missing syntax, to decide whether to propose a skill later.

## Migration Plan

Replace `--help-all`/`-H` with `--errors`, `-v` with `--version`, `-h` with `--help` and nested `help child` with `child --help` in current hactl references. No compatibility aliases or stored-data migration. Reverting the help change restores prior navigation without changing HA or workspaces.
