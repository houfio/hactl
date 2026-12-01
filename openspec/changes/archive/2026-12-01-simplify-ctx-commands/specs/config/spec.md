# Spec Delta

## REMOVED Requirements

### Requirement: Show effective settings
**Reason**: `context` is the only layered setting, and each `hactl ctx list` entry shows whether it is active, from which source and file.
**Migration**: Use `hactl ctx list`. A settings view can return when a second layered setting exists.
