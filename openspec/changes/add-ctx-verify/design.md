# Design

## Context

`hactl` resolves contexts and tokens (`src/active.ts`, `src/contexts.ts`), but no command talks to HA yet. The keychain layer already runs system tools as child processes, with secrets passed only on stdin (`src/keychain/run.ts`). Commands receive an injected `HactlContext`, so tests can replace everything outside a command's arguments. See `proposal.md` for why, and the `connections` and `contexts` specs for the required behavior.

## Goals / Non-Goals

**Goals:**
- An HTTP client and an SSH runner that later commands reuse unchanged.
- Every check can be tested without a real HA instance or SSH host.

**Non-Goals:**
- WebSocket. `/api/config` covers everything verify needs; the WebSocket client belongs to the first command that reads registries.
- Running remote commands through `sudo`. If the SSH user cannot run `docker`, verify reports it and the user fixes the permissions.

## Decisions

### `fetch` and SSH are injected

`HactlContext` gains `fetch` (same signature as the global) and `ssh(target, remoteCommand)`, which returns `{ code, stdout, stderr }`. The process context wires in the global `fetch` and the real runner; tests pass fakes that record calls and return canned answers.

- Alternatives considered: a local HTTP server and a fake `ssh` script on `PATH` in tests. Both test more of the real stack, but they are slower and the fake `ssh` cannot cover host-key failures convincingly. A single end-to-end test can still run the real runner against a stub `ssh` on `PATH`.

### HTTP client

One function, `request(context, token, path, schema)`:

- The URL is the context's `url` with any trailing slash removed, plus `path`, so a `url` with a base path behind a reverse proxy keeps it.
- `Authorization: Bearer <token>`, using `token.reveal()` only when building the header.
- `AbortSignal.timeout(10_000)`. An abort, a DNS or connection error, or a TLS error becomes `unreachable`, using the error's `cause` for the message.
- `redirect: 'error'`, so a token is never sent to a URL other than the context's own. A redirect fails as `unreachable`, with the hint to set the final URL with `hactl ctx set <name> --url`.
- 401 becomes `unauthorized`, any other non-2xx becomes `ha_error`, and the body is checked against an arktype schema (`ha_error` if it doesn't match).

The `/api/config` schema accepts only the fields verify uses (`version`, `state`, `components`) and ignores the rest. HA adds fields over time.

### SSH runner

Spawns `ssh -o BatchMode=yes -o ConnectTimeout=10 -- <target> <remoteCommand>` through the existing `findOnPath` / `runTool` helpers, which move from `src/keychain/run.ts` to a shared `src/run.ts`.

- `BatchMode=yes` disables password and passphrase prompts, and treats an unknown host key as a failure, never a prompt. Strict host key checking stays at the user's own setting; `hactl` never accepts a key for them.
- Exit code 255 is `ssh`'s own failure and becomes `ssh_failed`. If stderr contains `Host key verification failed` or `REMOTE HOST IDENTIFICATION HAS CHANGED`, the hint says to verify the key with `ssh <target>`; otherwise it says to set up key login. Any other exit code is the remote command's and is returned to the caller.
- Context fields used in a remote command (`configDir`, `container`) are wrapped in single quotes with embedded quotes escaped. They come from the trusted `contexts.json`, but quoting keeps a folder with a space from breaking the command.
- `--` before the target stops a target starting with `-` from being read as an option.

### Verify runs one SSH call per check

| Step | Remote command | Failure |
|---|---|---|
| docker only | `docker inspect -f '{{.State.Running}}' '<container>'`, expecting `true` | `container_not_running` |
| both | `test -r '<configDir>/.HA_VERSION'` | `config_dir_missing` |

The first SSH call also proves the login (exit 255 → `ssh_failed`). On `haos`, the SSH add-on's shell has `/config` mounted, so the check works as is. On `docker`, `configDir` is the host folder bind-mounted into the container.

- Alternative considered: one SSH call running a script that prints a marker per check. That saves a round trip, but makes it harder to map a failure to a code. At most two calls is cheap enough.

### `ssh` is optional, with no default

The context schema makes `ssh` optional on both union members, and `resolveContext` no longer fills in `root@<host of url>` on `haos`. `ResolvedContext.ssh` becomes `string | undefined`. The SSH runner takes a target, not a context, so the "is there a target?" check lives in one helper that commands needing SSH call first, raising `ssh_not_configured`. Verify does not call it: it checks `ssh` itself and skips the SSH steps.

- Alternative considered: keep the `haos` default and add an explicit opt-out (`--ssh none` or `--no-ssh`). That keeps today's zero-config `haos` setup, but adds a sentinel value to the schema, and the default guesses an SSH add-on that many HAOS users never install. An explicit target is one flag at setup time.
- Existing `haos` contexts without `ssh` silently lose SSH. Acceptable before 1.0: nothing uses SSH yet, so no command breaks; verify simply reports them as HTTP-only.
- `configDir` and `container` keep their defaults even without `ssh`, so adding `--ssh` later is enough to enable SSH.

### Install detection uses `components`

HA lists `hassio` in `/api/config`'s `components` exactly when a Supervisor manages it. `haos` expects it; `docker` expects it to be absent.

### Resolving a named context with its token

`resolveActiveContext` splits into choosing the name (from the active selection, or from the argument) and resolving a name to `{ context, token }`. The second part throws the existing `context_not_found` and `token_missing` errors, so verify and later commands share it.

## Risks / Trade-offs

- [Supervised installs report `hassio` but are not HAOS] → They show up as `install_mismatch` on a `docker` context. Out of scope for now; the message names the component, so the cause is visible.
- [SSH can reach a different instance than the URL] → Verify does not detect it: `config_dir_missing` only proves the folder belongs to some HA install. A version comparison was dropped because it misses instances on the same version and fails right after updates; comparing location fields from `.storage/core.config` is a possible later check.
- [Two SSH connections per verify] → Each costs one handshake. If that matters later, SSH connection reuse (`ControlMaster`) can be added in the runner without changing the specs.
- [Fake transports in tests can drift from real HA] → The `/api/config` schema is the single place that encodes HA's response, and it accepts unknown fields.
