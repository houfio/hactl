# Tasks

## 1. Canonical options and diagnostics

- [ ] 1.1 Configure long-only `--help` throughout the tree and root `--version`. Disable implicit help commands. Update existing shorthand fixtures and verify every registered option, including implicit ones, lacks a short alias. Test retired flags, bare groups, untargeted pull, literal `--` and stdin `-` with offline or fake dependencies.
- [ ] 1.2 Replace `--help-all` and `-H` with standalone `--errors` from the typed registry. Correct the README pointer. Verify code coverage, recovery text, clean streams and offline rejection of mixed invocations, retired switches and missing values before a write.
- [ ] 1.3 Give parser failures the deepest valid help path or a specific replacement hint. Test root, group and leaf mistakes, preserved spelling suggestions and exit statuses, with no user values interpolated into help paths.
- [ ] 1.4 Strengthen the existing AGENTS.md guidance: built-in help must suffice for safe use without skills or external docs; use long-form options exclusively, with no shorthand flags or aliases. Check current hactl documentation for stale invocations, excluding historical artifacts.

## 2. Navigation and reference layout

- [ ] 2.1 Generate the root index from registered summaries and workflow/effect metadata. Test one entry per line, complete route coverage, newer discovery features, mixed flow and sync effects, setup in the first 24 lines, scripting conventions and 80-column output.
- [ ] 2.2 Put the child index near the top of each group and merge resource capabilities with navigation. Verify each child appears once in its index, with supported operations and restrictions; preserve preview-first apply guidance and sync recovery details.
- [ ] 2.3 Render notices and examples before arguments and options, then labelled output and reference sections. Update shared and individual help content. Verify direct leaf pages still explain prerequisites, IDs, effects, failures, safe previews and recovery without parent-page dependencies.
- [ ] 2.4 Shorten wrapped examples and replace shell-active placeholders in copyable examples. Compare whole rendered blocks with intended invocations and parse them with inert handlers. Test repeated metrics, flow references, quoting, stdin and write previews without executing examples.

## 3. Integration verification

- [ ] 3.1 Run `npm run check` and `openspec validate simplify-cli-help --strict`. Check the built binary offline for long-form help, version, error lookup and invalid invocations with no credentials or workspace.
- [ ] 3.2 Walk the eight discovery tasks in the design using only installed help. Report paths, page and word counts, wrong turns, identity and safety gaps, and whether a later skill would add value. Distinguish inspection from an independent agent trial.
