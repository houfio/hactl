## MODIFIED Requirements

### Requirement: Tokens are never exposed
A token SHALL NOT be written to any file by hactl, printed by any command, or passed in any process argument list. A stored token SHALL live only in the OS keychain. When the literal token of the active context appears in anything hactl prints or writes, including values, log lines and error messages that come from the instance, it SHALL be replaced by `REDACTED`. No other value is redacted.

#### Scenario: Not in output
- **GIVEN** `home-b` has a stored token
- **WHEN** the user runs `hactl ctx list`, `hactl ctx token-set home-b` or `hactl ctx verify` with `home-b` active
- **THEN** the token appears in none of the output

#### Scenario: Environment token not in output
- **GIVEN** `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` set
- **WHEN** the user runs `hactl ctx list` or `hactl ctx verify`
- **THEN** the value of `HACTL_TOKEN` appears in none of the output

#### Scenario: Token logged by the instance
- **GIVEN** the instance logged the active context's token without any label
- **WHEN** the user runs `hactl logs`
- **THEN** the token is printed as `REDACTED`

#### Scenario: Other credentials are printed
- **GIVEN** an automation config contains a webhook ID
- **WHEN** the user runs `hactl get automations evening_lights`
- **THEN** the webhook ID is printed unchanged
