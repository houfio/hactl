# Local Home Assistant

`ha-instance.ts` starts and onboards a disposable Home Assistant from the
configuration in `dev-ha/`. The e2e tests and your own manual testing both use it,
in separate containers. It needs Node.js 26+ and a running Docker-compatible engine
the `docker` CLI can reach, such as Docker Engine or Podman, that can pull from
`ghcr.io`. Set `HA_VERSION` (such as `stable` or `beta`) to replace the pinned
monthly version. Docker keeps using the patch it downloaded first: run
`docker pull ghcr.io/home-assistant/home-assistant:<version>` for the latest one.

## E2e tests

```bash
npm run test:e2e
```

This builds hactl and runs it against a fresh instance with SSH access, which it
removes afterwards. It uses its own profiles, token and SSH key, never yours.
Home Assistant's log stays in `.cache/e2e-ha.log`. To run one file, build first:

```bash
node --test --test-global-setup=tests/e2e/setup.ts tests/e2e/sync.test.ts
```

## Manual testing

```bash
npm run dev:up
```

This starts Home Assistant on a loopback port and completes onboarding.
It creates a read-write `local` context or updates it without changing its mode, reuses a
working token, stores a replacement in the OS keychain if missing or rejected,
and verifies HTTP and WebSocket access. It never prints the token. The first
profile becomes the global choice on a fresh setup.
Use `HACTL_CONTEXT=local` with `HACTL_TOKEN` unset. New fixtures
load Energy, logbook, diagnostics and the storage helper integrations; existing
containers keep their configuration.

`npm run dev:down` removes the container and its state, invalidating its tokens.
The next `npm run dev:up` refreshes the URL and token automatically.

To exercise hactl's SSH features against the local instance, pass a public key:

```bash
npm run dev:up -- --ssh ~/.ssh/id_ed25519.pub
```

This adds an SSH sidecar container with a `docker` CLI that can reach the engine
socket, so the `ssh` route works exactly like `docker exec` on a remote host. It
also prints `HA_SSH`, the target for `hactl context set local --ssh <target> --install docker --container <HA_CONTAINER>`, and
`HA_SSH_KNOWN_HOST`, a line to append to `~/.ssh/known_hosts` yourself (hactl
requires strict host-key checking and the script never touches your SSH files).
`npm run dev:down` removes the sidecar too.
