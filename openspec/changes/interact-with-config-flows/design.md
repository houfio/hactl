# Design

## Context

HA config and options flows use different HTTP namespaces. Forms are partial, server-side interactions, not stored documents. An options update can return the same terminal type as creation without an assigned ID.

## Goals / Non-Goals

Support unattended, explicit single-step invocations. No local sessions, simulated validation, generic form interpreter, interactive prompts, OAuth, secrets, reauthentication or reconfiguration.

## Decisions

- Start with `threshold`, `utility_meter`, `derivative`, `integration`, and the sensor branches of `template` and `group`. Intersect HA's advertised helper handlers with reviewed paths; constrain menu choices and options branches before submitting. Do not expose arbitrary handler passthrough.
- Use `config:<flow_id>` and `options:<flow_id>` to select `/api/config/config_entries/flow` or `/api/config/config_entries/options/flow`. Recheck current handler and allowed step on resume, resolving options handlers to native entries. Never treat a supplied prefix as authorization. Use the same active context throughout.
- Preserve selector descriptions, defaults and suggestions separately through an allowlisted envelope. Reject unreviewed or sensitive fields and steps rather than echoing raw responses. Return only assigned identity and title on creation, original identity on update.
- HA may return a form with errors under HTTP 200 or schema errors under 400. Preserve the reference for corrections. Abort only an unsupported unfinished interaction started by this invocation when safe; otherwise give explicit recovery. Never retry a submission or infer success from a disappeared flow.

## Risks / Trade-offs

Inspecting a step may advance HA's flow manager. Review only stable form/menu resumptions and disclose effects. Flow IDs expire and cannot generally be enumerated. If HA cannot identify the original options entry on resume, stop before submission rather than guessing.
