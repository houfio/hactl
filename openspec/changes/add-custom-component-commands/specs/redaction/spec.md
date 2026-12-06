# Spec Delta

## ADDED Requirements

### Requirement: Component preimages are private recovery artifacts
In addition to private config backups, component transfer MAY persist raw preimages only in the private backup storage defined by `custom-component-commands`. Active context tokens SHALL NOT be persisted to those backups or deployable exports. Review output and diagnostics SHALL use shared redaction, and deployable exports SHALL be refused rather than altering component bytes when redaction would change them.

#### Scenario: Recognized credential in component export
- **WHEN** shared redaction detects a credential in a component being pulled
- **THEN** the export is refused without printing the raw bytes or publishing a partial tree
