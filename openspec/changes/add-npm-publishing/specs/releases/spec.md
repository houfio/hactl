# Spec Delta

## ADDED Requirements

### Requirement: npm package
Each release SHALL be published to the npm registry as `hactl`, with the release's version. Installing it MUST provide the `hactl` command on Node 26 or later, without installing other packages. The package is published only after the release's binaries pass their checks.

#### Scenario: Install from npm
- **GIVEN** release `v0.6.0` and a machine with Node 26
- **WHEN** a user runs `npm install -g hactl`
- **THEN** `hactl --version` prints `0.6.0`

#### Scenario: Failed release build
- **GIVEN** the release binary fails its smoke test
- **WHEN** the release workflow finishes
- **THEN** that version is not on npm

### Requirement: npm provenance
Each version published by the release workflow SHALL carry npm provenance naming that workflow of `houfio/hactl`. The workflow MUST NOT use a stored npm token.

#### Scenario: Provenance
- **WHEN** a user views a version published by the workflow on npmjs.com
- **THEN** it shows provenance from `houfio/hactl`
