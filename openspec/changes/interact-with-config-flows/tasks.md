# Tasks

## 1. Flow protocol

- [ ] 1.1 Capture sanitized protocol fixtures. Test unfiltered discovery with missing manifests, unknown domains, custom handlers and overrides. Confirm options eligibility per entry. Keep all domain examples in tests, never in production policy.
- [ ] 1.2 Add shared authenticated transport and typed references. Test wrong namespace, missing entry, expired reference, cancellation, inspection that advances a step and lost replies without retries or local sessions.
- [ ] 1.3 Normalize forms and menus by shape. Test unseen step IDs and menu choices, sections, selectors, visibility, read-only fields, omission and typed defaults versus suggestions. Test nested secret markers and password selectors independently, withheld text, bounded errors, unknown shapes and transitions to progress or external steps.
- [ ] 1.4 Register the six commands. Test read-only capability discovery, entry-specific eligibility, file/stdin input, offline usage errors, dependency failures, HTTP 200 and 400 corrections, immediate completion, aborts and terminal identities.

## 2. Navigation and verification

- [ ] 2.1 Document protocol limits, sensitive metadata limitations, entry IDs, completion versus activation, cancellation and uncertain outcomes in root, flow, helper and integration help. Show a complete form and explain why submission is not a patch.
- [ ] 2.2 Exercise the regression matrix below using fixtures and representative cross-process runs on disposable HA. Include helper menus, Switch as X and Workday, corrections, cancellation, omitted-field resets and stable identity. Record dependencies and unsupported step shapes. Verify runtime effects and clean up test entries.
- [ ] 2.3 Run `npm run check`, strict OpenSpec validation and source/bundle comparisons. Compare discovery to HA's unfiltered inventory. Confirm an unfamiliar handler works without production registration.

## Regression matrix (test inputs only)

- Helpers: `compensation`, `derivative`, `filter`, `generic_hygrostat`, `generic_thermostat`, `group`, `history_stats`, `integration`, `min_max`, `mold_indicator`, `random`, `statistics`, `switch_as_x`, `template`, `threshold`, `tod`, `trend`, `utility_meter`.
- Integrations: `workday`, `worldclock`, `time_date`, `local_todo`, `local_calendar`, `holiday`.
