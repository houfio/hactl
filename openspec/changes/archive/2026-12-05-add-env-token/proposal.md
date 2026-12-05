# Proposal

## Why

`hactl` reads tokens only from the OS keychain, so it cannot run where there is none: containers, CI runners and headless Linux hosts without a Secret Service. Selecting a context also always writes shared state (`ctx use`), so two processes cannot use different contexts at the same time.

## What Changes

- New `HACTL_CONTEXT`: selects the context for one process, ahead of `.hactl.json` and `config.json`.
- New `HACTL_TOKEN`: the token for the context named by `HACTL_CONTEXT`. With it, the keychain is not used for that context. It never applies to a context selected any other way, so a project file or `ctx use` cannot send it to another instance.
- A command that needs a token fails with `usage_error` when `HACTL_TOKEN` is set without `HACTL_CONTEXT`.
- A context entry's `token` can be `env`, and `active` can have `source` `env`, without a `path`.
- `ctx use` warns when `HACTL_CONTEXT` keeps another context active.
- A rejected `HACTL_TOKEN` gets a hint about the variable instead of `ctx token-set`.
- `HACTL_TOKEN` is removed from the environment of every process hactl starts.
- **BREAKING**: `HACTL_CONTEXT` was ignored before; it now selects the context.

## Capabilities

### New Capabilities

### Modified Capabilities
- `config`: an environment variable now selects the context, ahead of the files.
- `contexts`: tokens can come from the environment; entries show `env` for the token and the selection source; `ctx use` warns about `HACTL_CONTEXT`.
- `connections`: the hint for a rejected token depends on where the token came from.

## Impact

- `src/settings.ts` (selection), `src/active.ts` (token resolution), `src/entry.ts` (token and active state), `src/commands/ctx/*` (entries, `use` warning, help).
- `src/ws.ts` and `src/ha.ts` take the resolved context and token source, so every caller of `openHa` and `getConfig` changes.
- `src/run.ts` drops `HACTL_TOKEN` from child environments.
- Root help, `ctx --help`, `errors.ts` meanings and hints, README.
- No new dependencies.
