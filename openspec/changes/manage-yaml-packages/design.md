# Design

## Context

HA merges packages into its main configuration. Its check endpoint reads deployed files, not candidate text. Workspace mapping serialization cannot round-trip comments, tags or original line endings.

## Goals / Non-Goals

Deploy exact source files through existing resource commands. No general YAML project editor, package-to-entity inference, automatic activation or claim of runtime validation.

## Decisions

- Use the existing SSH config-directory resolver. Recognize the direct `homeassistant.packages: !include_dir_named packages` declaration structurally without evaluating tags or printing main-config contents. Require the directory except during explicit initialization. Refuse ambiguous includes, links and nested package files: HA keys packages by basename even below subdirectories.
- `init packages` creates only missing pieces. Insert at a verified YAML boundary without reserializing existing text. Stage, verify a unique private backup and recheck the original before replacement. Verify the resulting layout. Repeats and dry runs make no changes.
- Add a typed source-file input beside mapping and directory inputs. Retain `--file` and stdin; return exact bytes via `--source`, not `--config`. Check bounded UTF-8, single mapping syntax and duplicate keys without resolving HA tags or expanding secrets. Keep normal mapping restrictions intact.
- Hash original bytes and preview metadata, not source values. Stage outside the loader's `*.yaml` set on the same filesystem, verify transfers, recheck path and observed hash before rename or removal, then verify fresh content or absence. No automatic overwrite on uncertain outcomes.
- Route sync through the same source reader/writer, not canonical JSON or generated YAML. A package never promises runtime references. Keep v1 `{ hash }` records. Order after components for writes, reverse for removals.

## Risks / Trade-offs

An invalid deployment can remain on disk. Require an explicit `check --strict` before recommending restart; warnings may be unrelated and even a clean check cannot prove activation. For recovery, preview and reapply known-good source or remove a new file, check again, then activate separately. Do not roll back other writers' changes.
