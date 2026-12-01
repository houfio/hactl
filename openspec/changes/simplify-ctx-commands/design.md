# Design

## Context

Every command that prints a context builds its own object today (`src/commands/ctx/*.ts`, `src/commands/config/view.ts`). The context schema in `src/contexts.ts` is a union on a string `install`, with flat `ssh`, `configDir` and `container` and defaults filled in by `resolveContext`. The keychain interface only has `get`, `set` and `delete`. See `proposal.md` for why, and the `contexts` and `config` delta specs for the required behavior.

## Goals / Non-Goals

**Goals:**
- One function builds the context entry; no command assembles its own output.
- The stored context is the context: no defaults, so nothing differs between `contexts.json` and the output.

**Non-Goals:**
- Changing the error output or exit codes.

## Decisions

### Context shape

```
{ name, url, install: { type: 'haos' } | { type: 'docker', container }, ssh?: string }
```

`install` is a union on `type`; both members reject unknown keys, so `container` on `haos` fails as today. `container` is required on `docker`, so there is no default to fill in, and `resolveContext` and `ResolvedContext` go away: commands use the parsed definition directly.

- `container` belongs to `install` because it describes what runs, not how the host is reached. With `configDir` gone, nothing else would sit beside the SSH target, so `ssh` stays a plain string.
- Alternative considered: `ssh: { target, configDir?, container? }`. It tied `container` to SSH and kept `configDir`, which nothing needs once `/config` is fixed.

### `/config` everywhere, `docker exec` on Docker

| Install | Config folder check |
|---|---|
| `haos` | `test -r /config/.HA_VERSION` over SSH |
| `docker` | `docker exec '<container>' test -r /config/.HA_VERSION` over SSH |

- On `haos`, SSH add-ons expose the config at `/config`: older ones mount it there, newer ones mount `/homeassistant` and link `/config` to it (seen on a current HAOS install: `/config -> /homeassistant`).
- On `docker`, the container always sees its config at `/config`, whether the host side is a bind mount or a named volume, so hactl never needs the host path. The SSH user already needs docker access for the container check, so `docker exec` adds no new permission.
- Alternative considered: deriving the host folder from `docker inspect`'s mounts. It fails for named volumes, which usually only root can read.

### `ctx set` merge

1. On create, `--url` and `--install` are required, and `--container` when the type is `docker`.
2. `--install` replaces the whole `install` object: `haos` drops the container; `docker` takes `--container` or keeps the existing one, and fails without either.
3. `--container` alone updates the container of a `docker` context and fails on `haos`.
4. `--ssh` sets the target; `--no-ssh` removes it, and both together fail with `usage_error`. stricli only negates boolean flags with `--no-`, so `--no-ssh` parses as its own boolean flag beside the string `--ssh` (confirmed with a probe).

### One entry builder

`contextEntry(definition, { active, token })` returns the entry: the definition with trailing slashes removed from `url`, plus `token` and `active`. Two helpers supply the inputs:

- `activeState(settings, name)`: `false`, or `{ source }` plus `path` for `project` and `global`, from the already-resolved `context` setting.
- `tokenState(keychain, name)`: `set`, `missing`, or `unknown` on any keychain error, so listing never fails on the keychain.

`ctx list` loads contexts and settings once and maps every definition. The other commands build the single entry after (or, for `delete`, before) their change. `verify` does not print the entry: it prints only `{ version, state }` from `/api/config`, so only one context shape exists.

- The stored `url` is not rewritten; only the output drops the trailing slash. Requests already join paths without double slashes.
- `ctx list` checks the active selection with `requireContext`, so an undefined selection fails with `context_not_found` naming its source, as `ctx current` does today.

### Token existence without reading the token

The keychain interface gains `has(name): Promise<boolean>`.

| | macOS | Linux |
|---|---|---|
| `has` | `security find-generic-password -s hactl -a <name>` without `-w`: exit 0 = present, 44 = absent | `secret-tool lookup service hactl context <name>`; stdout is discarded inside the process |

`secret-tool` has no existence-only query. The value never leaves the process and is not kept, so this still satisfies "tokens stay in the keychain".

### Removing commands

`ctx describe`, `ctx current`, `config view` and the `config` route map are deleted, and `app.ts` routes only `ctx`. `hactl config …` then fails with `usage_error` like any unknown command.

## Risks / Trade-offs

- [An SSH add-on that exposes the config only at `/homeassistant`] → `verify` fails with `config_dir_missing` and a hint naming `/config`. If such add-ons turn up, the check can fall back to `/homeassistant` without changing the context shape.
- [`ctx list` makes one keychain call per context] → Acceptable for a handful of contexts; on macOS each call is a short `security` process.
