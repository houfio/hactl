# Local Home Assistant

`instance.ts` starts and onboards a disposable Home Assistant from the
configuration in `config/`. The e2e tests and your own manual testing both use it,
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

This starts Home Assistant on a loopback port and points the `local` context at it,
with a token in the OS keychain. Use it with `HACTL_CONTEXT=local` and
`HACTL_TOKEN` unset. The container keeps its state until `npm run dev:down` or a
different Home Assistant version removes it.

For packages and components, add SSH access with a public key:

```bash
npm run dev:up -- --ssh ~/.ssh/id_ed25519.pub
```

A second container then gives SSH access to the engine, like a remote Docker host.
Add the printed `HA_SSH_KNOWN_HOST` line to `~/.ssh/known_hosts` yourself and run:

```bash
hactl context set local --ssh <HA_SSH> --install docker --container <HA_CONTAINER>
```
