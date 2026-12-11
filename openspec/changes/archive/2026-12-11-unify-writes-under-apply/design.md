# Design

## Context

Today each write path owns its full pipeline: `apply` (editor configs, dashboards, helpers) with mandatory guards for dashboards and helpers, backups and `rollback`; `registry` (1,657 lines) with mandatory `--if-hash` over a computed impact hash; `integration` with reload and impact-hashed delete; `components` with allowlist, partial pushes, backups and locks. `sync` reuses the dashboard, helper and component adapters with its own preimages. See proposal.md for why they merge.

## Goals / Non-Goals

**Goals:**
- One kind adapter interface behind `apply`, so `sync-as-apply-wrapper` can drive every syncable kind the same way.
- `get <kind> <id>` prints exactly the body `apply --file` accepts for automation, script, scene, helper and dashboard, so `get` → edit → `apply` round-trips.

**Non-Goals:**
- Changing `sync` behavior. It keeps its own engine until `sync-as-apply-wrapper`; only its dependence on the removed allowlist and standalone backups is cut.
- Config flows (adding integrations), blueprint writes, zones, persons and tags.

## Decisions

- **Kind adapter.** Each kind implements: parse the file into its canonical form, read live (present or absent, plus hash), diff, check references, write (create/update/delete), and read back with kind-specific normalization. `apply` owns flags, dry-run output, the `--if-hash` recheck and the verified result. Alternative: keep per-command pipelines and only rename commands; rejected because it keeps the duplicated guard and backup logic and gives sync nothing uniform to call.
- **Hash = canonical JSON of the file form.** For every kind the hash covers exactly what `--file` describes (dashboards: metadata plus body; components: the sorted manifest). The impact-based hashes of `registry` and `integration delete` go: the preview still shows impact, but the guard is about the item itself. Alternative: keep impact hashes; rejected as complexity for a guard that is now optional.
- **Registry kinds merge, config kinds replace.** Areas, floors, labels, entities and devices have many HA-managed fields, so their files are partial: present fields set, `null` clears. Automations, scripts, scenes, helpers and dashboards are replaced whole, matching how HA stores them and what `sync` needs.
- **Areas, floors and labels create from the name.** HA derives their ID from `name`; apply reports the assigned ID instead of failing when it differs. These kinds stay out of `sync`, so a differing ID cannot desynchronize a workspace.
- **Components mirror exactly.** `--dir` always replaces the live tree, removing omitted files, so the old `--remove-missing`, `--if-absent` and partial-push refusal disappear. Upload goes through the existing SSH/tar route with a final manifest read-back.
- **YAML parser for every kind.** Reuse the bounded YAML 1.2 loader built for dashboards (`yaml` dependency already present); any JSON file parses as YAML.
- **`call` and required responses.** `call` reads the service list it already fetches for validation; when `response` is `required` it sets `return_response` and prints the data.

## Risks / Trade-offs

- [No backups: a mistaken delete cannot be restored by hactl] → `--dry-run` shows exactly what is removed; help points to `get` before changing and to Git.
- [Unguarded writes can overwrite a concurrent UI edit] → `--if-hash` stays available; previews print the live hash to pass on.
- [Component mirror removes files the user forgot locally] → Dry-run lists `removed`; deleting a whole component stays blocked while an integration entry uses it.
- [Existing `contexts.json` with `components` stops loading] → Accepted: no migration, per project rules; the error names the field.
