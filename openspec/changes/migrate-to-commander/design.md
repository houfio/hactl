## Context

Stricli routes saved little code and misrouted flags before pull targets. The Commander trial passed the operation suite and reduced the command layer by about a fifth.

## Goals / Non-Goals

Use library parsing and formatting directly. Do not introduce a framework adapter, duplicate the kind registry or change HA operations.

## Decisions

- Build a fresh command tree per invocation. Capture the existing injected context in actions, keeping parser dependencies out of the domain.
- Register pull's batch action on its parent, not a fallback route. Share flags across resource routes and validate unsupported combinations before I/O.
- Override process exits and route output through the existing scrubbed streams. Keep stable codes and statuses, not library-specific messages.
- Keep the curated root overview and error reference; delegate option and argument layout to Commander.

## Risks / Trade-offs

The bundle grows modestly. Guard against last-value-wins parsing, unintended negation of `--no-ssh`, help dispatching actions and values consuming a preview flag. Exercise both source and packaged builds.
