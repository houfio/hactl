# Design

## Context

Releases carry three bare binaries (`hactl-<os>-<arch>`), built as Node single-executable apps, and the macOS one is ad-hoc signed. `HactlContext` already injects `fetch`, so network code is testable with fakes. SHA256SUMS was dropped because GitHub publishes a `digest` (`sha256:<hex>`) per asset in the releases API.

## Decisions

- **Installer from `main`**: the script lives at the repo root and is fetched from raw.githubusercontent.com. It can briefly run ahead of the latest release, which is acceptable because it only depends on the stable asset names and the `latest/download` redirect.
- **Installer verifies the digest**: it calls `GET api.github.com/repos/houfio/hactl/releases/latest` (or `.../tags/v$V`), pulls the `browser_download_url` and `digest` of the `hactl-<os>-<arch>` asset out of the pretty-printed JSON with `sed`/`awk` (no `jq`), downloads that URL, and compares `sha256sum` (or `shasum -a 256`) with the digest. Using the asset's own URL ties digest and bytes to one release. A missing digest or failed lookup aborts; it never installs unverified. The `--version` run still follows, to catch an unrunnable file.
- **Upgrade uses the API**: `GET api.github.com/repos/houfio/hactl/releases/latest` or `.../releases/tags/v<version>`, then picks the asset named `hactl-<process.platform>-<process.arch>` and reads its `browser_download_url` and `digest`. The 60 requests/hour unauthenticated limit is plenty; a 403/429 maps to `unreachable` with the status in the message.
- **Replace by rename**: temp file in the binary's own folder (same filesystem, so `rename` is atomic), `chmod 755`, run `<tmp> --version`, rename over `process.execPath`. Renaming rather than writing in place keeps the running process's inode and the macOS signature valid.
- **Binary detection**: `node:sea`'s `isSea()`. Anything else fails `not_a_binary`; the binary's folder is checked with `access(W_OK)` before downloading.
- **Version parsing**: strip one leading `v`, require `x.y.z`, otherwise `usage_error`. Comparison is equality only; direction is the user's call.
- **Upgrade network goes through `context.fetch`**, and the run of the downloaded file through the existing `runTool` helper, so tests fake both.

## Risks / Trade-offs

- Parsing JSON with text tools breaks if GitHub changes its formatting; the abort-on-missing-digest rule makes that fail loudly, and the parsing is tested against a captured API response. The unauthenticated API limit (60 requests/hour per IP) can block installs on shared IPs; the error says so.
- `main` serving the installer means a bad push breaks installs immediately; CI-free shell is a small surface, and `shellcheck` is easy to add later.
- The platform-to-asset mapping exists twice (shell and TypeScript). Both follow the `releases` spec's naming; a test pins the TypeScript side.
- Upgrading a binary installed in a root-owned folder fails rather than escalating; the user reruns with their own privileges.
