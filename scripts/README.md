# Local Home Assistant for manual testing

With Node.js 26+ and a running Docker-compatible engine the `docker` CLI can
reach, such as Docker Engine or Podman, that can pull from `ghcr.io`:

```bash
npm run dev:up
```

This starts Home Assistant 2026.12.2 on a loopback port and completes onboarding.
It creates a read-write `local` context or updates it without changing its mode, reuses a
working token, stores a replacement in the OS keychain if missing or rejected,
and verifies HTTP and WebSocket access. It never prints the token. The first
profile becomes the global choice on a fresh setup.
Use `HACTL_CONTEXT=local` with `HACTL_TOKEN` unset. New fixtures
load Energy, diagnostics and the storage helper integrations; existing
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
