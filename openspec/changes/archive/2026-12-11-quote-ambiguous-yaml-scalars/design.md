# Design

## Context

Pull serializes `live.form` with the `yaml` package's default (YAML 1.2 core) stringifier. That stringifier already quotes strings that would resolve differently under 1.2 (`"0o12"`, `"~"`), and its `version: '1.1'` mode quotes the 1.1 cases (`"0:00:00"`, `"yes"`, `"y"`, `"1_000"`, `"2024-01-01"`) but writes `0o12` plain. Neither mode covers both.

## Goals / Non-Goals

**Goals:**
- One rule: a string is quoted when either version would read it as something else.

**Non-Goals:**
- Changing how `apply` or `sync push` parse files (they stay YAML 1.2).
- Rewriting files that are not pulled.

## Decisions

- **Build a Document and mark scalars.** Create a `yaml` Document from the form, visit every string scalar (keys included), and set its type to double-quoted when `parse(value, { version: '1.1' })` or `parse(value)` is not exactly that string. Alternative: maintain a regex list of 1.1 forms; rejected because the parser is the authority and the list would drift.
- **Only single-line plain candidates.** Multi-line strings keep the stringifier's block style; their content cannot be misread as a scalar of another type.
- **Double quotes.** They match what the stringifier already uses for 1.2-ambiguous strings, so files have one quoting style.

## Risks / Trade-offs

- [The next pull adds quotes to existing files, producing a one-time diff] → Expected and limited to ambiguous scalars.
