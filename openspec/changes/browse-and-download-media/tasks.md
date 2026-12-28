# Tasks

## 1. Browse media

- [ ] 1.1 Give WebSocket commands their own reply limit, with 60 seconds for `media_source/browse_media` and `media_source/resolve_media`. Verify with a fake socket that silence on these gives `timeout` after 60 seconds, and that other commands keep 10 seconds and their current error.
- [ ] 1.2 Add the schemas and the read-only `media` kind with source listing, folder detail, ID validation and failure hints. Test HA order, omitted flags, `notShown`, an item that is both file and folder, an unfamiliar source, a file ID, an offline `usage_error` and that no thumbnail address is printed.
- [ ] 1.3 Write `get media` help with a complete path from a source to a recording. Verify the help and capability table tests pass and examples fit 80 columns.

## 2. Fetch bytes safely

- [ ] 2.1 Extract the shared request handling from `getJson` and add a byte response that decides on the token by origin. Test that same-origin requests keep the token, path prefix, admin and 401 errors, and that other servers get no token, may redirect and are named only by host in errors.
- [ ] 2.2 Add content checks for streams, playlists, web pages, empty answers and the listed signatures. Test each refusal, a mislabelled image and an unrecognised but declared audio type.
- [ ] 2.3 Write to an exclusively created `0600` file under one time limit. Test an existing path and a missing folder offline, a file that appears during the request, a broken transfer, an interrupt and an endless body; every failure must leave no new file and never change an existing one.

## 3. Download command

- [ ] 3.1 Add `hactl download` with `--output` and `--timeout` for cameras, image entities, other entity pictures and media items. Test each source, a missing entity, an entity without a picture, a resolved file that gives 404 and a `read-only` context.
- [ ] 3.2 Add `--thumbnail` and `--folder`. Test a preview on the item, a preview only in the listing, no preview, invalid combinations offline and that the item is never resolved.
- [ ] 3.3 Write the command help, list `download` in the root help as a local change, widen the `download_failed` description and point `get entity` help to it. Verify with the help and `--errors` tests, including the placeholder and privacy warnings.

## 4. Integration checks

- [ ] 4.1 Run `npm run check` and `openspec validate browse-and-download-media --strict` and resolve failures.
- [ ] 4.2 On a disposable instance, browse to a stored media file, download it and compare hashes. Also download a camera still, an uploaded image, a person's picture and generated speech, and confirm that a camera stream is refused.
- [ ] 4.3 With read-only access to an instance that has a real camera integration, browse to a recording, download it and its preview, and confirm that both open and that nothing changed on the instance.
