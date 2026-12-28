# Design

## Context

`getJson` in `src/ha/http.ts` is the only authenticated HTTP path and always parses JSON. `openHttpStream` decodes text. WebSocket commands share a 10-second reply limit, and only the commands in `timedCommands` report silence as `timeout`. `get` is driven by kinds, whose `one` hook may return any object.

What Home Assistant 2026.12 does:

| Input | Result |
|---|---|
| `/api/camera_proxy/<id>`, `/api/image_proxy/<id>` | Current image, accepts the bearer token, 404 for an unknown entity |
| `entity_picture` attribute | Relative path, or an absolute address on another server |
| `media_source/resolve_media` | `{ url, mime_type }`; relative and usually signed, or absolute. A missing local file still resolves and only gives 404 when fetched |
| `media_source/browse_media` on a file | Item with `thumbnail` for some integrations, an error for others |
| `media-source://camera/…` and `media-source://image/…` | A stream, not a still |

Labels are unreliable: a recording can be listed as an image but be a video, and a `.jpg` can hold a PNG. Some WebRTC cameras have no still at all, so HA serves a bundled placeholder with status 200.

## Goals / Non-Goals

**Goals:** One download path for every source, driven by what HA returns. A result that exists is complete and is media.

**Non-Goals:** Integration-specific code, a general authenticated GET for any HA path, playlist or WebRTC support, resuming downloads, detecting placeholders.

## Decisions

1. **A `media` kind for browsing and a separate `download` command.** Browsing prints JSON about resources, which is what `get` does, and gets `--limit` and `--count` for free. Writing a file is a distinct operation. `get media --output` would give one kind a side effect that no other `get` has. The kind has no write, sync, search or related side.
2. **The shape of the ID selects the source.** `media-source://` and entity IDs cannot collide, so no `--type` flag is needed. HA paths are refused: accepting them would turn the command into raw API access.
3. **`camera` and `image` have fixed routes; every other entity uses `entity_picture`.** This covers media players, persons and custom integrations with one rule. The two routes live in the operation, as entity domains are not hactl kinds.
4. **One byte request that decides on the token by origin.** Resolve the address against the context's base URL. On the same origin, reuse the bearer token, the 401 handling and `redirect: 'error'`; keep a path prefix for relative addresses. Elsewhere, allow only `http:` and `https:`, send no `Authorization` and follow redirects. Share error mapping with `getJson` by extracting the request part instead of copying it. Build messages from the host only.
5. **Check before creating the file.** Reject by resolved and answered type (`multipart/*`, HLS and DASH playlists, `icy-*` headers), then inspect the first bytes. Accept a recognised signature (JPEG, PNG, GIF, WebP, AVIF/HEIC, MP4) or a declared `image/*`, `video/*` or `audio/*` type. A playlist signature or anything else is `download_failed`.
6. **Write straight to the destination with exclusive creation (`wx`, `0600`).** This cannot overwrite, needs no hard links and works on any filesystem. Remove the file on failure and on interrupt through the existing `onInterrupt`. A temporary file with a rename could overwrite a file that appeared meanwhile. The trade-off is that others can see an incomplete file while it downloads; the printed result marks completion.
7. **`--thumbnail` browses the item itself.** The item is never resolved, which avoids starting a stream on the recorder. Some integrations show a preview only on the parent's `children`, and HA does not say which folder an item is in. Supporting those needs a second ID for a narrow case, so they fail with `not_found` for now; an option can be added later without breaking anything. For the same reason `get media` does not mark items as having a preview: that would promise more than `--thumbnail` can do. Printing preview addresses was rejected, as they can be signed.
8. **Longer reply limit per command.** Replace the `timedCommands` set with limits per command: 60 seconds for the two media commands, the current 10 for the rest. Raising the shared limit would slow down detection of a lost connection everywhere.
9. **Reuse `download_failed`.** Its meaning becomes a file that could not be downloaded or did not pass its checks. A new code would describe the same failure to callers.

## Risks / Trade-offs

- [A placeholder looks like a success] → hactl cannot recognise it for every integration. Help says so and points to recordings.
- [HA can direct the client to any address, including the local network] → Trusted integrations choose these addresses, as they do for browsers. No token is sent, only media is saved and errors omit the address.
- [Radio stations without `icy-*` headers look like files] → `--timeout` ends them and the partial file is removed.
- [`fetch` waits at most 5 minutes for headers and between chunks] → A longer `--timeout` only helps while data keeps arriving. Map this to `timeout` and state it in help.
- [A killed process can leave a partial file] → Only `SIGKILL` or power loss; the missing result shows it did not finish.
- [Integrations differ] → Rules depend on HA's own answers, not on integration names. Unexpected answers fail without leaving a file.
