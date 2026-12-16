# Design

## Context

HA owns the interaction and validation. Its frontend renders forms and menus but also handles specialized previews, progress, external authorization and chained flows. A handler listing gives neither a safe preview nor proof that dependencies are loaded. Entry capabilities depend on the installed entry.

## Goals / Non-Goals

Support explicit single-step invocations across CLI processes. Share transport, field normalization and lifecycle handling. Do not reproduce frontend controls, local sessions, validation rules or integration-specific schemas. No interactive prompts, credential handling, OAuth, reauthentication, progress polling, external steps or subentries.

## Decisions

- Separate Commander registration, protocol handling and HA transport. Dispatch on response type and field shape, never on domain, provenance, step names or a fixed set of menu branches. A previously unseen handler needs no code change if its steps fit the protocol.
- Use unfiltered `GET /api/config/config_entries/flow_handlers` as the inventory. Filtered lists and loaded manifests may enrich rows but must not drop unclassified handlers. Do not probe by starting flows. Check `start` against that inventory; check `options` independently against the actual entry and `supportsOptions`. Neither advertising a handler nor supporting reconfiguration implies options support.
- Use `config:<flow_id>` and `options:<flow_id>` to select `/api/config/config_entries/flow` or `/api/config/config_entries/options/flow`. Validate the returned namespace-specific handler, flow ID and current step on resume; resolve options handlers to native entries. A prefix routes requests, not proof of identity or origin. Stay in the same context. Cancellation uses the named resource directly, without a preliminary step execution.
- Decode bounded form and menu structures recursively, including sections, visibility, read-only flags and selector constraints. Treat step and menu IDs as opaque data. A choice must be present in the current menu. Stop on unknown structures or conditions that cannot be evaluated. Validate each response independently, including errors and transitions after a submission.
- Reject a whole step before display or submission if any nested field signals a secret, password or credential input. `secret: true` and password text selectors are independent; neither strips values. Project only known structural metadata and bounded typed values such as numeric and boolean defaults or suggestions. Mark withheld free-text values by presence, never echo them. Omit arbitrary descriptions, placeholders, error text, titles and raw payloads. Use safe field identifiers and error codes or a generic fallback.
- Send only explicitly supplied visible editable fields, never fill from defaults or suggestions. Omission may remove an optional setting or restore a default. Do not silently discard unknown inputs. HA owns validation.
- Interpret `create_entry` by namespace: creation needs the assigned entry ID; options use the established original ID even without a result object. Completion is not proof of successful setup. Do not follow chained flows. Defer reconfiguration: even successful updates can return `abort` and inspection need not identify the target. Never interpret an arbitrary abort as success.
- HA may return a form with errors under HTTP 200 or schema errors under 400. Preserve the reference for corrections. For unsupported pending steps give explicit cancellation guidance instead of progressing or silently cancelling. Never retry a submission or infer success from a disappeared flow.

## Risks / Trade-offs

Starting can immediately create an entry. Fetching a step, including a pre-submit check, can run it again and clear prior errors. Report corrections from the original response. A flow ID is not a step version: validate input against the returned step and stop on a terminal or unsupported result. Flow IDs expire and user flows cannot generally be enumerated. Updating options may reload an integration or change related entities.

HA does not certify that unmarked fields are non-sensitive, that a menu destination is supported, or that an arbitrary reference came from this CLI. Trust the selected HA installation and its integrations, not arbitrary output text. Do not promise universal redaction or accept credentials. Only initiate creation and options; do not offer reconfiguration or claim to identify every foreign flow from a bare reference.
