#!/bin/sh
# Installs the hactl release binary for this platform. HACTL_VERSION and HACTL_INSTALL_DIR are optional.
set -eu

repo=houfio/hactl

fail() {
  echo "install: $*" >&2
  exit 1
}

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) os= ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) arch= ;;
esac
if [ -z "$os" ] || [ -z "$arch" ] || [ "$os-$arch" = darwin-x64 ]; then
  fail "unsupported platform $(uname -s) $(uname -m); releases cover macOS arm64 and Linux x64/arm64"
fi
asset="hactl-$os-$arch"

if [ -n "${HACTL_VERSION:-}" ]; then
  api="https://api.github.com/repos/$repo/releases/tags/v${HACTL_VERSION#v}"
else
  api="https://api.github.com/repos/$repo/releases/latest"
fi
dir="${HACTL_INSTALL_DIR:-$HOME/.local/bin}"

if command -v sha256sum >/dev/null 2>&1; then
  hash_file() { sha256sum "$1" | cut -d ' ' -f 1; }
elif command -v shasum >/dev/null 2>&1; then
  hash_file() { shasum -a 256 "$1" | cut -d ' ' -f 1; }
else
  fail "neither sha256sum nor shasum is available to verify the download"
fi

status=0
release="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$api" 2>/dev/null)" || status=$?
if [ "$status" -ne 0 ]; then
  if [ -n "${HACTL_VERSION:-}" ]; then
    fail "release lookup failed for v${HACTL_VERSION#v}: no such release, or GitHub could not be reached (rate limited?)"
  fi
  fail "release lookup failed: GitHub could not be reached (rate limited?)"
fi

# One chunk per "name" key, so this holds however the JSON is laid out.
chunk="$(printf '%s' "$release" | tr '\n' ' ' | sed 's/"name":/\
&/g' | grep "^\"name\": *\"$asset\"" | head -n 1)" || true
[ -n "$chunk" ] || fail "the release has no $asset asset"
digest="$(printf '%s' "$chunk" | grep -o '"digest": *"sha256:[0-9a-f]*"' | sed 's/.*sha256:\([0-9a-f]*\)"/\1/' | head -n 1)" || true
[ -n "$digest" ] || fail "no digest found for $asset; refusing to install it unverified"
url="$(printf '%s' "$chunk" | grep -o '"browser_download_url": *"[^"]*"' | sed 's/.*: *"\(.*\)"/\1/' | head -n 1)" || true
[ -n "$url" ] || fail "no download URL found for $asset"

mkdir -p "$dir"
tmp="$(mktemp "$dir/.hactl.XXXXXX")"
trap 'rm -f "$tmp"' EXIT

curl -fsSL -o "$tmp" "$url" || fail "downloading $asset failed"
[ "$(hash_file "$tmp")" = "$digest" ] || fail "digest mismatch for $asset; nothing was installed"
chmod 755 "$tmp"

version="$("$tmp" --version 2>&1)" || {
  case "$version" in
    *libatomic*) fail "the binary needs libatomic; install libatomic1 and rerun" ;;
    *) fail "the downloaded binary does not run: $version" ;;
  esac
}

mv -f "$tmp" "$dir/hactl"
echo "Installed hactl $version to $dir/hactl"
case ":$PATH:" in
  *":$dir:"*) ;;
  *) echo "Add $dir to your PATH to run hactl." ;;
esac
