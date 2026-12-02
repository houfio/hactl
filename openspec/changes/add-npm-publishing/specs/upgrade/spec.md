# Spec Delta

## MODIFIED Requirements

### Requirement: Release binaries only
`upgrade` SHALL run only from a release binary. From source, or under `node`, it MUST fail with `not_a_binary` and change nothing. When the binary's folder is not writable, it MUST fail with `upgrade_not_writable`, naming the folder.

#### Scenario: From source
- **WHEN** `hactl upgrade` runs from a checkout
- **THEN** it fails with `not_a_binary`

#### Scenario: System folder
- **GIVEN** `hactl` is at `/usr/local/bin/hactl`, owned by root, and the user is not root
- **WHEN** the user runs `hactl upgrade`
- **THEN** it fails with `upgrade_not_writable` naming `/usr/local/bin`, with a hint to rerun with the needed permissions

#### Scenario: npm install
- **GIVEN** `hactl` was installed from npm
- **WHEN** the user runs `hactl upgrade`
- **THEN** it fails with `not_a_binary`, with a hint to run `npm install -g hactl@latest`
