# Design

## Context

Redaction is applied at many output points (40 modules import `src/redact.ts`) and in input and export guards: `apply` refuses `REDACTED` placeholders, `sync adopt`/`pull` and `components pull` refuse content redaction would change, and `template`, `traces`, `logbook`, `history` and `watch` read every state first to collect "known secret values". See proposal.md for why it goes.

## Goals / Non-Goals

**Goals:**
- One output rule: the active context's literal token becomes `REDACTED`.
- Remove every input, export and prefetch path that exists only for redaction.

**Non-Goals:**
- Editing requirements in capabilities that later changes retire or rewrite (`config-workflows`, `dashboard-commands`, `helper-commands`, `registry-mutations`, `integration-lifecycle`, `custom-component-commands`, `queries`, `snapshots`, `diagnostics` (diagnose) and `git-sync`). Their "redacted" wording becomes moot once those changes land.

## Decisions

- **Scrub at the output boundary.** Apply the token scrub where JSON, text lines and error messages are written (the shared print and error paths, plus files hactl writes), instead of per command. One place cannot be forgotten by a new command. Alternative: keep per-command calls to a smaller `redact()`; rejected because it keeps the 40 call sites.
- **Literal match only.** The scrub replaces exact occurrences of the active token, including when HACTL_TOKEN supplies it. No shape-based detection (Bearer, JWT): those were for third-party credentials.
- **Streams.** `logs --follow` and `watch` print line by line; a token never spans lines in practice, so scrubbing each line is enough.
- **Private backup token refusal goes.** The rule that refused to back up content containing the active token existed so backups stay printable-safe; backups disappear in `unify-writes-under-apply`, and they are never printed anyway.

## Risks / Trade-offs

- [Credentials from the instance reach agent transcripts and shared output] → Documented in root help; users who need it can filter output themselves.
- [Specs listed under Non-Goals still mention redaction until the follow-up changes land] → Implement the four changes in order before cutting a release.
