# Design

## Decisions

- Use stable registry IDs, not user-facing names or runtime states, for existing resources. Use typed patch fields rather than forwarding arbitrary JSON to HA. Distinguish omitted fields from documented clears. For ID changes, track the stable registry entry separately from its mutable entity ID.
- Digest a deterministic preflight projection including the active target, action, exact requested update and relevant live data. When an operation can affect another record, include known affected records and check the projection again immediately before sending the write.
- Use registry/API evidence for the expected effects of an automatic ID, main-entity selection and deletion. Do not probe support with mutations or promise that unknown external references were found. Report unsupported behavior rather than trying to simulate a write in a preview.
- Verify the affected HA registry fields by read-back. Keep redacted preimages for existing resources in private state for manual review, not as a promise that a deleted ID or cascading changes can be recreated.

## Risks / Trade-offs

Registry APIs vary by HA version. Neither preflight nor a hash can make the write atomic against other clients.
