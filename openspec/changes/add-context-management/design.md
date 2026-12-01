# Design

## Context

Nothing is built yet. Constraints: Node ≥ 24, TypeScript, arktype for schemas and `@stricli/core` for command parsing as the only runtime dependencies, all outside data checked with a schema, system binaries (`ssh`, `git`, `tar`) called as child processes, and never printing credentials. See `proposal.md` for why contexts come first, and the `contexts` and `config` specs for the required behavior.

The model is the familiar kubectl-style context pattern (named contexts, a current selection, a `ctx` shortcut, a project file found by searching upward), with two deliberate choices: project files can only select a context, and no command prints a token.

## Goals / Non-Goals

**Goals:**
- One resolved, typed `Context` value that later commands receive, without knowing where it came from.
- No path from an untrusted folder to a token.
- No npm dependencies beyond arktype and `@stricli/core`.

**Non-Goals:**
- Keeping a token secret from an agent that has its own shell. The agent can call `security` or `secret-tool` directly. The goal is that `hactl` never exposes a token by accident: not in files, output, process arguments or transcripts.
- A general output envelope for all commands. `ctx` and `config view` print plain JSON; a later change can wrap it.

## Decisions

### Two global files, split by trust

```
~/.config/hactl/
  contexts.json   trusted: { "contexts": [ { name, url, install, ssh?, configDir?, container? } ] }
  config.json     layered:  { "context"?: string }      same schema as any .hactl.json
```

- `contexts.json` holds everything that decides where a token goes or how a host is reached. It is read only from the global folder.
- `config.json` holds only settings safe for any folder to set (the trust rule in the `config` spec).
- Switching context rewrites only `config.json`, so a failed switch can never damage context definitions.
- Alternatives considered:
  - One file with `current-context`, as kubectl-style tools usually do. This mixes trusted and overridable data, and makes "what may a project file contain?" a list to keep in sync by hand.
  - Calling the trusted file `secret.json`. Rejected because it holds no secrets. The name would invite putting real secrets there, and would mislead people looking for the token.

### Context schema is a discriminated union on `install`

An arktype union of two object types that reject undeclared keys, discriminated on `install`. `docker` requires `ssh` and allows `container`; `haos` forbids `container`. Defaults are applied after parsing, so the file stores only what the user set, and `ctx describe` shows the resolved values.
### Layer resolution is one pure function

The input is the flag values, the environment, the nearest project file (path plus parsed content) and the global file. The output is, for each key, `{ value, source, path? }`. `config view` prints this directly, and `ctx current` and the override warning are derived from it.

- File discovery and reading happen before the function runs, so it can be unit-tested without a filesystem.
- Upward search stops at the filesystem root. Stopping at `$HOME` or a git root was considered and dropped, because `hactl` is no longer tied to git and a stop at `$HOME` would surprise people working outside it.

### Keychain through system tools, behind one small interface

The interface is `get(name)`, `set(name, token)` and `delete(name)`. Its implementation is chosen by `process.platform`:

| Operation | macOS (`security`) | Linux (`secret-tool`) |
|---|---|---|
| set | `security -i`, with `add-generic-password -U -s hactl -a <name> -w <token>` written to its **stdin** | `secret-tool store --label "hactl <name>" service hactl context <name>`, token on stdin |
| get | `find-generic-password -s hactl -a <name> -w`, read from stdout | `secret-tool lookup service hactl context <name>` |
| delete | `delete-generic-password -s hactl -a <name>` | `secret-tool clear service hactl context <name>` |

- With `security -i`, the token never appears in the argument list. `security add-generic-password -w <token>` would expose it to `ps`.
- Before passing a token to `security -i`, check it against a strict character set. HA long-lived tokens are JWTs: `[A-Za-z0-9._-]`. Anything else is rejected, so nothing needs quoting.
- On other platforms, or when the tool can't be found on `PATH`, the error is `keychain_unavailable`. There is no file fallback, by decision.
- Alternatives considered:
  - A native npm keyring module (adds a native dependency and a build step on install).
  - A 0600 token file (rejected by decision).

### Token input

`token-set` reads one line from a hidden TTY prompt, or all of stdin when it isn't a TTY. It trims the trailing newline and rejects empty input. There is deliberately no way to pass the token as a flag. To get the targeted message the spec asks for (stricli's unknown-flag error is generic), `token-set` declares a hidden, optional `token` flag whose handler always fails with a usage error pointing to stdin.

In memory, the token is a branded `Secret` whose `toString`, `toJSON` and `inspect` return `<redacted>`.

### Commands with stricli

Only the `ctx` family and `config view`. Long forms such as `config set-context` and `use-context` are left out to keep the agent-facing surface small; they can be added later as aliases. `ctx set` does not switch to the new context, so creating a context never changes which instance the next command talks to.

```
hactl (route map)
  ctx (route map, defaultCommand: list)
    list | use <name> | current | describe <name> | set <name> | delete <name> | token-set <name>
  config (route map)
    view
```

- **Why stricli:** it has no dependencies, flag and argument types flow into each handler, `--help` is generated, command code loads lazily, and every handler gets an injected context. Alternative considered: `node:util` `parseArgs` with a hand-written typed command table. That would mean writing routing, help and per-command typing ourselves.
- **Explicit `ctx use`.** Switching never relies on a bare `ctx <name>`, because a context name could match a subcommand. Because `list` is the default command, stricli passes an unknown word after `ctx` to `list` as a positional. `list` therefore declares one optional positional that it never uses for listing. If the positional is given, the handler fails with the usage error the spec asks for, suggesting `hactl ctx use <word>` when the word is a defined context. Without that positional, stricli would reject the word itself with its generic error, before the handler runs.
- **`--context` is a shared flag definition**, added to each command that resolves a context (`ctx list`, `ctx current`, `config view`, and later every HA command). This uses no global-flag integration, so each command's type says whether it takes the flag.
- **Kebab-case flags:** `scanner.caseStyle: "allow-kebab-for-camel"`, so `configDir` is accepted as `--config-dir`.
- **The injected context** carries `process` (stdout, stderr, stdin, env, cwd) and the keychain backend. Tests run the real command tree against a fake context and fake keychain, with no child process.
- **Flag values** are parsed with stricli's parsers. Whole objects (a context after `ctx set` merges, every file read) are checked with arktype.

### Errors

Errors use tagged classes with a stable `code`: `config_error`, `context_not_found`, `no_context`, `token_missing`, `keychain_unavailable`, plus `usage_error` for bad arguments. Each carries a `hint` with the next command to run, and all of them print the code, message and hint to stderr. `token_missing`'s hint tells the agent to ask the user to run `hactl ctx token-set <name>`, not to try storing a token itself.

Any failure exits non-zero; the stable code, not the exit number, tells the caller what went wrong, so stricli's exit codes are used as they are. Stricli's own parse errors (unknown flags, missing arguments, unknown commands) get the `usage_error` prefix through its message hooks, so every failure still starts with a stable code.

## Risks / Trade-offs

- [`security -i` reads commands from stdin; any quoting mistake corrupts the command] → Strict token character check before writing it; a test that stores and reads back a token through a fake `security` binary.
- [macOS may show an "allow access" dialog when another binary created the item] → Every item is created and read by `/usr/bin/security`, so its access list matches. Check this manually on a real Mac.
- [Linux without a running Secret Service (for example over SSH) can't store tokens, and there is no fallback] → A clear `keychain_unavailable` message. `hactl` is expected to run on the user's own machine and reach HA hosts over SSH, so servers don't need a keyring.
- [A stale `config.json` points at a deleted context] → `ctx delete` clears the global selection. Any other stale selection fails with `context_not_found`, naming its source.
- [Strict project-file schema: adding a key later breaks older `hactl` versions reading newer files] → Acceptable for a private tool. The error names the file and key.

## Migration Plan

There is no installed base, so nothing needs migrating. Instance B is set up with `hactl ctx set` and `hactl ctx token-set`.

## Open Questions

- A command to write `.hactl.json`, such as `hactl ctx pin <name>`. For now users create the file by hand; adding the command later changes no requirement here.
- Windows support (Credential Manager has no command-line tool that reads a secret back). Deferred until someone needs it.
