# Tasks

## 1. Restart command

- [x] 1.1 Add `hactl restart` with the call, the disconnect wait, reconnect polling, the `RUNNING` check and the output. Test a restart with and without a call answer, `STARTING` before `RUNNING`, `RUNNING` without a prior disconnect not counting, and refusal with HA's message. Document the command, its output and failures in its help and root help.
- [x] 1.2 Add `--timeout`. Test invalid timeouts and a timeout naming the last state.

## 2. Call hint

- [x] 2.1 Name `hactl restart` in the timeout hint of `call homeassistant.restart`. Test the hint and update the `call` help.

## 3. Verification

- [x] 3.1 Restart the local test instance with a valid and an invalid configuration. Run `npm run check` and `openspec validate add-restart-command --strict`.

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
