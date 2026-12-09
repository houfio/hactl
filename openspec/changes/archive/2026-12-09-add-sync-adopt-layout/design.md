# Design

## Context

Manifest entries already carry a relative `file` or `dir`, validated for workspace containment, symlinks, duplicates and file type. `exportLive` takes an optional path and falls back to the kind default; only `sync pull` passes one (the entry's existing path). The manifest is rewritten in full on every adopt and pull from the entry list alone, so any other top-level field would be dropped today.

## Goals / Non-Goals

**Goals:**
- Choose the export path once, at adopt time, either per call or by convention.

**Non-Goals:**
- Moving existing entries or renaming files.
- Templates beyond `{id}`, such as splitting a helper ID into domain and name.

## Decisions

1. **One `--path` flag** for both files and component directories instead of separate `--file` and `--dir`. The kind already decides which it is, and two flags would allow invalid combinations.
2. **Precedence `--path` > `layout` > default**, so the convention never blocks a one-off.
3. **Layout lives in the manifest**, not in local settings, because the repository's file layout is shared by every checkout; it holds only paths, so it adds no route to endpoints or credentials. The manifest stays version 2 because every existing manifest remains valid.
4. **Validate templates when the workspace is read**, with a sample ID, so a broken layout fails on `plan` instead of only on the next adopt. The rendered path is validated again with the real ID.
5. **Paths are checked before any write**, with the same checks adopt already applies to the default path, so a refused path leaves workspace and baselines unchanged.

## Risks / Trade-offs

- [IDs with dots, such as helper IDs, produce paths like `helpers/input_boolean.guest_mode.json`] → Acceptable and predictable; documented in help.
