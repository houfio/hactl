# Tasks

## 1. Package

- [x] 1.1 Make `package.json` publishable: drop `private`, add `bin`, `files`, `repository` and `prepublishOnly`, and move the bundled dependencies to dev dependencies. Verify that the packed tarball installs into an empty prefix and runs `--version` and `ctx list`.
- [x] 1.2 Name npm in the `not_a_binary` hint, `hactl upgrade --help` and the README install section. Verify `npm run check` passes.

## 2. Release workflow

- [x] 2.1 Add the `publish` job to `.github/workflows/release.yml`. Verify the file parses.

## 3. First publish (maintainer)

- [ ] 3.1 Publish the first version by hand from its release tag. Verify `npm view hactl version` shows it.
- [ ] 3.2 Register `release.yml` as a trusted publisher with `npm publish` allowed. Verify with `npm trust list hactl`.
- [ ] 3.3 On the next release, verify the workflow publishes and the version shows provenance.
