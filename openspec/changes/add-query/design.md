# Design

## Context

- `call` builds service data, checks targets, and handles `--response` and rejected calls; `query` needs the same.
- `get services` already derives `response: "required"` from HA's `response.optional: false`.
- HA's developer docs describe a response-only action as one that does nothing but return data, and an optional-response one as one that does something. HA does not enforce this.

## Goals / Non-Goals

**Goals:** one command that is safe to allow for reading through services; a rule later commands can follow.

**Non-Goals:** raw WebSocket or HTTP commands, which are not planned; running scripts or other optional-response services without `call`; a list of allowed or denied services kept in `hactl`.

## Decisions

**A separate command, not a `--read-only` flag on `call`.** Permission rules usually match how a command starts, and a forgotten flag would allow everything.

**Trust HA's marking.** Ask `get_services` on the same session before calling, and refuse unless `response.optional` is `false`, so anything unclear is refused. Alternative: a built-in list of services, which would miss integrations and need upkeep.

**One command per service.** `call` refuses response-only services instead of offering a second way to run them. It has to read the service list to know, which `call` does once per run.

**`query` only runs services.** Other reads get their own commands or go under `get`.

## Risks / Trade-offs

- [An integration marks a service that changes something as response-only] → Cannot be detected; say so in `--help`.
- [A script that only reads still needs `call`] → Accepted.
- [`call` now makes one more request] → Accepted.
- [Changes that add target flags to `call` must reach `query`] → Both build their target flags from one definition.
