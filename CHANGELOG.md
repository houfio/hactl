# Changelog

## [0.25.0](https://github.com/houfio/hactl/compare/v0.24.0...v0.25.0) (2026-12-28)


### ⚠ BREAKING CHANGES

* **registry:** disabled and hidden can be "integration", in files and in get, and leaving them out lifts that restriction. get also prints "device" or "config_entry" for items that are off because of their owner. Area documents without temperatureEntity and humidityEntity clear them.
* **sync:** sync push skips items that changed only in Home Assistant unless --force is given. Status prints local and remote instead of status. Pull, push and forget print one list of rows with kind, id and operation, both for --dry-run and for the real run. A pull without IDs no longer restores deleted files.
* **sync:** sync status --unmanaged omits untouched entities and devices unless --all is given.

### Features

* **media:** browse media and download images and recordings ([f5d19ff](https://github.com/houfio/hactl/commit/f5d19ff360577665e288f2366b026168fe463e3d))
* **registry:** write complete files and enable what an integration disabled ([f122cb8](https://github.com/houfio/hactl/commit/f122cb83b1cadc1e1899f5a07f98212248641102))
* **sync:** check what works in status when the context has no SSH ([b04b30c](https://github.com/houfio/hactl/commit/b04b30c5a5f7b1d10a1746850540abd71b8e73f8))
* **sync:** list only customised entities and devices as unmanaged ([c0dbb81](https://github.com/houfio/hactl/commit/c0dbb8176344932660d2c50ac0cac4e05a8b4216))
* **sync:** send only local changes and describe both sides the same way ([ee77b2e](https://github.com/houfio/hactl/commit/ee77b2ee0b6032867c35672abe4ab16f274c5b16))


### Bug Fixes

* **flow:** wait for approval on a device before giving up on a step ([24b5ec6](https://github.com/houfio/hactl/commit/24b5ec69e9e746d0aab716a8889890e525556fef))
* **history:** print changes recorded without a state as null ([d51b977](https://github.com/houfio/hactl/commit/d51b977ab08e0fe6426c7d7146b5d260c5b2823e))
* **integration:** show in help how to reload an entry ([12d5f7a](https://github.com/houfio/hactl/commit/12d5f7af0fb6da37c073e8c3ffa4f3c9f6d89bc1))
* **sync:** explain in help that device files belong to one instance ([8a817f8](https://github.com/houfio/hactl/commit/8a817f8315a99c295ee0d8f306c5d51f42e309b8))


### Performance Improvements

* **sync:** read items in bulk or in parallel instead of one by one ([47c5235](https://github.com/houfio/hactl/commit/47c5235a73201151eb6747fefe58042e2f0e8e41))

## [0.24.0](https://github.com/houfio/hactl/compare/v0.23.0...v0.24.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* **sync:** a targeted sync pull returns the same lists as a full pull, and sync forget returns an array.

### Features

* **sync:** pull and forget several items at once ([a739726](https://github.com/houfio/hactl/commit/a739726978d2b97a73c3a25b833393b2f5ffecc0))


### Bug Fixes

* **auth:** renew browser logins during long commands through one shared login ([7c1c93e](https://github.com/houfio/hactl/commit/7c1c93e3d229af5959e0262d4be43b20d4de5740))
* **restart:** renew an expiring login while waiting and stop on a rejected token ([51e83f2](https://github.com/houfio/hactl/commit/51e83f29baa1c1f0ccd94773effea65aaf2c73ef))

## [0.23.0](https://github.com/houfio/hactl/compare/v0.22.0...v0.23.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* **context:** report the effective credential source in auth only
* **auth:** sign in through Home Assistant and replace token-set with login --token
* **context:** require access mode and refuse writes before authentication
* **context:** Remove top-level install from each profile in contexts.json. Replace any SSH string with an object containing target, install and, for Docker, container. See hactl context --help.

### Features

* **auth:** sign in through Home Assistant and replace token-set with login --token ([f45bb55](https://github.com/houfio/hactl/commit/f45bb55be090b469c1a921a0532ea470460395c8))
* **context:** report the effective credential source in auth only ([dc89ab1](https://github.com/houfio/hactl/commit/dc89ab1579ddbfaba8bd63e6b66b90fc402239b4))
* **context:** require access mode and refuse writes before authentication ([ac9f788](https://github.com/houfio/hactl/commit/ac9f788a1032adf34737b3b755d131c4b9178f84))
* **context:** simplify first connection and scope installation settings to SSH ([5b9ea83](https://github.com/houfio/hactl/commit/5b9ea832110e30014056e974dd0722581f617e16))


### Bug Fixes

* **context:** serialize profile and selection writes across CLI processes ([6d12dee](https://github.com/houfio/hactl/commit/6d12deef1bf30a1df7bc765040bf69631583698b))

## [0.22.0](https://github.com/houfio/hactl/compare/v0.21.0...v0.22.0) (2026-12-17)


### ⚠ BREAKING CHANGES

* apply and push reference issues and deferred rows use target: {kind, id} instead of flat kind and reference fields.
* simplify history and related modes and restrict apply overrides

### Features

* explain recorded decisions and hourly coverage with Temporal windows ([3078862](https://github.com/houfio/hactl/commit/3078862fe5b129aa617b1f15a9f08a5f400e49a1))
* preview surviving references for selected removals and entity renames ([c22e55c](https://github.com/houfio/hactl/commit/c22e55c3a2f13aba048057c1aeb1779e305e8c77))
* simplify history and related modes and restrict apply overrides ([aeb1d61](https://github.com/houfio/hactl/commit/aeb1d616499e611e39bf39a8f47c692046f2c250))
* validate complete workspaces, trace dependencies and push individual items ([82b5d7a](https://github.com/houfio/hactl/commit/82b5d7a98c056135998b97be97bf8dfed778229b))


### Bug Fixes

* align diagnostic windows, trace privacy and Energy preflight ([a6eeaea](https://github.com/houfio/hactl/commit/a6eeaea1b38dc9f0a09babb5e02290e160d88031))
* count only applicable hourly metrics by default ([28585d7](https://github.com/houfio/hactl/commit/28585d789bb03a495c0f74ef852dfec715b1ebfc))
* defer runtime entity checks until registration instead of predicting IDs ([4b28a96](https://github.com/houfio/hactl/commit/4b28a966b1b175843c8bc7319fc722282f58a2c4))
* point search help to the standalone workspace selector ([df269fb](https://github.com/houfio/hactl/commit/df269fb9618f3b1ea1d4421cbfe351180a474ab0))
* predict runtime entities only for new sync providers ([65f1e17](https://github.com/houfio/hactl/commit/65f1e1735f15af4e9852f8b25de631a46305a268))
* preserve list positions when extracting structured references ([3f29d0c](https://github.com/houfio/hactl/commit/3f29d0c5ea12e5465dbd9362189d6bb6c7e69d9a))
* resolve dashboard statistic references against Recorder metadata ([54fcfee](https://github.com/houfio/hactl/commit/54fcfee638cc02382282f8d56122b749cbc19803))
* resolve runtime providers and surface hidden workspace blockers ([72f8363](https://github.com/houfio/hactl/commit/72f83630d10c32c809758c823356fc4f8d87cbed))
* resolve sync dependencies before ordering and unify reference targets ([db54be7](https://github.com/houfio/hactl/commit/db54be76b50fde6e3876b0006c2efd427a85a563))
* scan a shared script configuration without guessing its runtime owner ([cbf1ff3](https://github.com/houfio/hactl/commit/cbf1ff3c2cd295d40e21b5fbd4f209fcb7e3c658))
* unify chart references, template evidence and registry ownership ([43700d5](https://github.com/houfio/hactl/commit/43700d5de6c27ceb092276565d0983f8ebb822ee))


### Performance Improvements

* share inspection reads without caching write guards or verification ([5f3b9d5](https://github.com/houfio/hactl/commit/5f3b9d5d87b0ff2bbbfd30549aa476cf345cf86d))

## [0.21.0](https://github.com/houfio/hactl/compare/v0.20.0...v0.21.0) (2026-12-17)


### ⚠ BREAKING CHANGES

* **cli:** rename ctx to context and standardize command builders
* unify CLI help navigation and use long-form options only
* unify resource addressing, discovery and deployed reference checks

### Features

* discover Recorder statistics and query period history ([f6fd503](https://github.com/houfio/hactl/commit/f6fd503da11e4d736dc026aea53decdabb0a8bfe))
* **sync:** resolve project-relative workspaces from .hactl.json ([0fc91b5](https://github.com/houfio/hactl/commit/0fc91b5bd4b9ce690b8abb7d9cb8e6143d07970e))
* unify CLI help navigation and use long-form options only ([c6c44ee](https://github.com/houfio/hactl/commit/c6c44eedf67fb202750ae932059b149b0ab6b890))
* unify resource addressing, discovery and deployed reference checks ([16868a9](https://github.com/houfio/hactl/commit/16868a9140a6da632e23f991f3e48bea189a8547))


### Code Refactoring

* **cli:** rename ctx to context and standardize command builders ([95ee09c](https://github.com/houfio/hactl/commit/95ee09c78a4cc9206ec88bab7337c728fea02adb))

## [0.20.0](https://github.com/houfio/hactl/compare/v0.19.0...v0.20.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* **cli:** get helpers replaces entity with entities and adds domain and source. Counts include read-only helpers. Use source=storage for editable documents. Multi-word --search now matches across fields.
* **cli:** Replace hactl apply <kind> <id> --delete with hactl delete <kind> <id>. The delete-only apply integration route is removed. Use delete integration <entry-id> instead.
* **cli:** Use documented switches without values. Omit a switch to disable it instead of passing --dry-run=false or implicit --no-* forms. Explicit --no-ssh remains supported. Use hactl --help-all at the root and --help on commands. Scripts should match the exit status and stderr code rather than diagnostic prose.
* **energy:** sync now treats energy.yaml at the workspace root as a managed document. Move unrelated files with that name before pushing. Export with `hactl get energy --config` and review a dry run first: omitted managed lists are cleared. Use `hactl sync forget energy` to stop tracking without resetting Home Assistant.
* **apply:** apply now replaces user-managed registry metadata rather than merging it. Omitted optional fields reset, including user-set hidden and disabled flags. Areas, floors and labels require name even on update. Export with `hactl get <plural> <id> --config`, retain every setting you want to keep and review `--dry-run` before writing. Refresh older exports that recorded HA-owned restrictions as user settings. Registry sets are compared without ordering; the lock format remains version 1.
* **sync:** sync push now blocks divergent unlocked takeovers. Review sync status and sync push --dry-run before authorizing known conflicts with batch-wide --force. Identical files still adopt without HA writes.

### Features

* **apply:** unify document replacement and export editable JSON ([c9b3ea2](https://github.com/houfio/hactl/commit/c9b3ea28840d4faa7a1bcba27ed71953c86a869c))
* **cli:** expand helper discovery and align collection text filters with search ([bca435b](https://github.com/houfio/hactl/commit/bca435b0cad8e5cc643633c2fa896a72354345f9))
* **cli:** follow Home Assistant configuration and options flows by protocol ([3b569ed](https://github.com/houfio/hactl/commit/3b569ed55ef260520a7df56abc41acc363f8a1ad))
* **cli:** initialize and manage Home Assistant YAML packages over SSH ([90a5797](https://github.com/houfio/hactl/commit/90a579796ffb4c28c1f4e7db9f54e01c84c9faa4))
* **cli:** render offline task navigation and contextual apply help ([f5c2bfc](https://github.com/houfio/hactl/commit/f5c2bfcb1e4da13a5fc74b8b88a16976f0f72ed5))
* **cli:** separate resource deletion from apply ([c10c955](https://github.com/houfio/hactl/commit/c10c955a2f182453105cba6da0b0957f02bf10ae))
* **cli:** streamline navigation, explain pull by kind and clarify recovery ([dc1b3b4](https://github.com/houfio/hactl/commit/dc1b3b4cadcf0f7d7f6a472a5e8dedb63e2d0b0c))
* **energy:** manage built-in Energy preferences with get, apply and sync ([89c865d](https://github.com/houfio/hactl/commit/89c865d928a1ed8b851d228c5a1f3f3483faec2f))
* **sync:** add status, pull previews, offline forget and guarded writes ([0a6b257](https://github.com/houfio/hactl/commit/0a6b257f7c754b496f7a80d65c97a3611dc4f6db))


### Bug Fixes

* **cli:** clarify preview recovery and workspace ownership ([9b79ebe](https://github.com/houfio/hactl/commit/9b79ebe13f84a972ae97ff45f2c48e49a7592449))
* **dev:** seed included YAML files before starting a fresh HA instance ([f586132](https://github.com/houfio/hactl/commit/f586132380fc9ebd09b83092c47f9f9de9f50169))


### Code Refactoring

* **cli:** migrate to Commander and generate resource commands ([7490069](https://github.com/houfio/hactl/commit/7490069435a013736c82d27ba0db060440f6340a))

## [0.19.0](https://github.com/houfio/hactl/compare/v0.18.0...v0.19.0) (2026-12-14)


### Features

* **sync:** start pulled device files with a generated hactl header line ([0bc1370](https://github.com/houfio/hactl/commit/0bc1370e7eca6fc8a556606e31d799d7c65a84a9))


### Bug Fixes

* **dev:** run the local Home Assistant on 2026.12.2 ([bdebe9b](https://github.com/houfio/hactl/commit/bdebe9b56118bb210d11b6da4569a044f3448e04))

## [0.18.0](https://github.com/houfio/hactl/compare/v0.17.1...v0.18.0) (2026-12-13)


### ⚠ BREAKING CHANGES

* **sync:** hactl-lock.json becomes { "version": 1, "items" } with { "hash" } entries (plus the registry "id" for entities); other locks fail with config_error, so re-create them with `hactl sync pull <kind> <id>` per item. Push writes floors, labels and areas first and devices and entities after the configs, and deleting a helper or script that a managed file still references now fails with not_found.
* **apply:** config_invalid also means Home Assistant rejected an automation or script config. `apply` and `sync push` refuse such configs before writing, and their dry runs list the problems in "errors". HTTP refusals now carry HA's message.

### Features

* **apply:** validate automations and scripts with Home Assistant before writing ([9fe73dc](https://github.com/houfio/hactl/commit/9fe73dcf48be1202b80b5f8b5b507fba11320216))
* **sync:** sync areas, floors, labels and entity and device metadata ([b2d825f](https://github.com/houfio/hactl/commit/b2d825feeecbb322781625fd02b27a42eed130a5))

## [0.17.1](https://github.com/houfio/hactl/compare/v0.17.0...v0.17.1) (2026-12-11)


### Bug Fixes

* **sync:** refuse a bare pull or empty push outside a workspace ([72d2ae2](https://github.com/houfio/hactl/commit/72d2ae230a7576e964cb179c19c6a5c2e72a0982))

## [0.17.0](https://github.com/houfio/hactl/compare/v0.16.0...v0.17.0) (2026-12-11)


### ⚠ BREAKING CHANGES

* **sync:** hactl-lock.json maps each managed ID to the hash of its file form; ID-list locks fail with config_error, so re-create them with `hactl sync pull <kind> <id>` per item. `sync push` refuses items changed in Home Assistant since the lock recorded them, and `sync pull` skips files with local edits, unless `--force`.

### Features

* **get:** print integration and device diagnostics with --diagnostics ([5f3686e](https://github.com/houfio/hactl/commit/5f3686e0076efa7f9cc656132a8ea6e627915554))
* **sync:** quote pulled strings that YAML 1.1 or 1.2 would misread ([888490f](https://github.com/houfio/hactl/commit/888490f98633818d0ac91fd9499524f2229605d1))
* **sync:** record item hashes in the lock and refuse conflicting writes ([2aeac91](https://github.com/houfio/hactl/commit/2aeac9194eb6ea91c0f0beee220b2a472afe9ea7))

## [0.16.0](https://github.com/houfio/hactl/compare/v0.15.0...v0.16.0) (2026-12-11)


### ⚠ BREAKING CHANGES

* **call:** print the changed states Home Assistant reports and drop --wait
* **sync:** rebuild sync as pull and push over get and apply
* remove diagnose, snapshot, diff and rarely needed reads
* make apply the single write command for every editable kind
* stop redacting instance data and only scrub the active token

### Features

* **call:** print the changed states Home Assistant reports and drop --wait ([dda5156](https://github.com/houfio/hactl/commit/dda51564153469169c3052be33dad734d4fdf14b))
* make apply the single write command for every editable kind ([95f89fe](https://github.com/houfio/hactl/commit/95f89febf5f810db7e487447e558afd289f996a5))
* remove diagnose, snapshot, diff and rarely needed reads ([1b1b1a0](https://github.com/houfio/hactl/commit/1b1b1a0efb32c871452798e3f8d0a70769021b5d))
* stop redacting instance data and only scrub the active token ([8f4703e](https://github.com/houfio/hactl/commit/8f4703ea9a153a68844076d4928142e0094d5eb3))
* **sync:** rebuild sync as pull and push over get and apply ([b5d52fc](https://github.com/houfio/hactl/commit/b5d52fc0b4136431525ad57d0f478ac06211bd1d))

## [0.15.0](https://github.com/houfio/hactl/compare/v0.14.0...v0.15.0) (2026-12-10)


### ⚠ BREAKING CHANGES

* **components:** remove omitted component files and prune whole components
* **sync:** prune owned IDs removed from the workspace and add sync release

### Features

* **components:** remove omitted component files and prune whole components ([c69e485](https://github.com/houfio/hactl/commit/c69e485ef7a2dbd81cba8a29683607cd6be92a73))
* **sync:** prune owned IDs removed from the workspace and add sync release ([8b03e33](https://github.com/houfio/hactl/commit/8b03e33188b1e768130de2ead6bddbe8c9139837))

## [0.14.0](https://github.com/houfio/hactl/compare/v0.13.1...v0.14.0) (2026-12-09)


### ⚠ BREAKING CHANGES

* **sync:** report list changes by element and add plan --summary
* **sync:** name the live and local sides in plan field changes

### Features

* **get:** show entity name and state in single-config output ([41552d7](https://github.com/houfio/hactl/commit/41552d726905c534eae0ed557293ce57dbe071ea))
* **registry:** delete orphaned entity registry entries ([a13136a](https://github.com/houfio/hactl/commit/a13136a2a2a0735feb2f236126daff21b7fab90e))
* **sync:** choose the adopt export path with --path or a manifest layout ([90016b5](https://github.com/houfio/hactl/commit/90016b5b3ae11276a52d1fe4a97e151795eb153f))
* **sync:** name the live and local sides in plan field changes ([f1d1e95](https://github.com/houfio/hactl/commit/f1d1e95e42ac63d3c766ee9a2b32c34ea99be8fb))
* **sync:** recover baselines after a fresh checkout or lost state ([7872912](https://github.com/houfio/hactl/commit/7872912d3fa849b275f084c89ee5e9a949ea0512))
* **sync:** report list changes by element and add plan --summary ([8c5f8a8](https://github.com/houfio/hactl/commit/8c5f8a862155a70059681c117f74f90e7f710d56))


### Bug Fixes

* **redaction:** name the offending location in a deployable-export refusal ([a6a480d](https://github.com/houfio/hactl/commit/a6a480d8258d8ba2f329d36daecdbd17c7401d27))

## [0.13.1](https://github.com/houfio/hactl/compare/v0.13.0...v0.13.1) (2026-12-09)


### Bug Fixes

* **dashboards:** check entity ids in card entity and entities values ([718d83b](https://github.com/houfio/hactl/commit/718d83b64745bf756af244bec822b5f6a1ead2cd))
* **helpers:** treat restored registry orphans as absent, not YAML-defined ([859270e](https://github.com/houfio/hactl/commit/859270efaa195cc4e03a4b2f182444b7ab5945fd))

## [0.13.0](https://github.com/houfio/hactl/compare/v0.12.0...v0.13.0) (2026-12-09)


### ⚠ BREAKING CHANGES

* add storage lifecycle for dashboards and helpers in apply, rollback and sync
* extend snapshots and reads with registry fields, config entries, exposed entities and blueprints

### Features

* add storage lifecycle for dashboards and helpers in apply, rollback and sync ([8ed2b9a](https://github.com/houfio/hactl/commit/8ed2b9a15028f39c59372083ae4d5b7a48c97124))
* **diagnose:** add integration and device diagnostics with --diagnostics ([9da19c5](https://github.com/houfio/hactl/commit/9da19c501ce052428d3ce974c2da0be6141c05c4))
* extend snapshots and reads with registry fields, config entries, exposed entities and blueprints ([043e6d8](https://github.com/houfio/hactl/commit/043e6d8316cc92c4589ecf7116622a49b302c353))
* **restart:** add hactl restart that waits until Home Assistant runs again ([d8460a4](https://github.com/houfio/hactl/commit/d8460a44dba8e82100b2890e7b26b93bb94bb204))


### Bug Fixes

* correct snapshot version in diff help ([daa82d5](https://github.com/houfio/hactl/commit/daa82d50f15f5fe34f10a5412a24c491c49a2db8))
* handle closed output pipes ([f7a4ccf](https://github.com/houfio/hactl/commit/f7a4ccfe7439b23b18fe2a88ee991da4ee326b8f))

## [0.12.0](https://github.com/houfio/hactl/compare/v0.11.0...v0.12.0) (2026-12-08)


### ⚠ BREAKING CHANGES

* diagnose without a target, --approve <hash> on registry and integration delete, and the components push preimage output field are gone.
* **snapshot:** refuse to diff a snapshot against another instance
* **rollback:** require --if-hash or --if-absent guard before restoring ([#61](https://github.com/houfio/hactl/issues/61))

### Features

* add guarded git sync workflow ([#72](https://github.com/houfio/hactl/issues/72)) ([fee4c92](https://github.com/houfio/hactl/commit/fee4c929eface1875caadf080706e65af3588579))
* **components:** add allowlisted custom component pull and push over SSH ([3ba9e3c](https://github.com/houfio/hactl/commit/3ba9e3cc61c6e3161ca5aa1adc2e8f110f1140fa))
* **dashboards:** add dashboard read, apply and rollback commands ([#70](https://github.com/houfio/hactl/issues/70)) ([b5f9cfd](https://github.com/houfio/hactl/commit/b5f9cfdb31ef8bf758f958407c947a0820966ef4))
* fold instance diagnose into overview and unify guards and backups ([0097aaa](https://github.com/houfio/hactl/commit/0097aaa28098e26965024b0104c33effde02bd7d))
* **integration:** reload and remove config entries with reviewed impact ([b236a82](https://github.com/houfio/hactl/commit/b236a82c2d834949017e789d68e804df94a69f50))
* **logbook:** add --limit to keep only the newest entries ([ef4a4a0](https://github.com/houfio/hactl/commit/ef4a4a0fba002a8f8b35819c53219d17dcaafd04))
* **registry:** change areas, floors, labels and entity and device metadata ([ce46c81](https://github.com/houfio/hactl/commit/ce46c8189ef44a8bf7458f6fc4a774172d8f0b59))
* **rollback:** require --if-hash or --if-absent guard before restoring ([#61](https://github.com/houfio/hactl/issues/61)) ([91d24cc](https://github.com/houfio/hactl/commit/91d24ccc3458c2620391a4f809c5205025d1e0c5))
* **snapshot:** refuse to diff a snapshot against another instance ([15c5ef3](https://github.com/houfio/hactl/commit/15c5ef3a65f0ccdd3049ba3807d5c3fea7771bf8))
* **sync:** add dashboard and custom-component sync kinds ([303fbf4](https://github.com/houfio/hactl/commit/303fbf4b338d55ff9bbe52bb3d54de86a7623ad9))


### Bug Fixes

* clean errors for snapshot --out, registry-less entities and empty windows ([9138170](https://github.com/houfio/hactl/commit/9138170e1192ddb4463b7461924639125aed1d5a))
* **logbook:** accept entries whose source is null ([c2bd98c](https://github.com/houfio/hactl/commit/c2bd98c9673959921053c53590ba65b589f208c7))
* match the HA service-to-action rename and ignore non-service action values ([8030f7f](https://github.com/houfio/hactl/commit/8030f7fbccb9024e6953ecba97a087169a08a59f))
* **watch:** explain that other event types need an admin token ([ce07ee5](https://github.com/houfio/hactl/commit/ce07ee5056b402f8068e5d6216dfaa4358c1d209))

## [0.11.0](https://github.com/houfio/hactl/compare/v0.10.0...v0.11.0) (2026-12-06)


### Features

* add guarded config apply and rollback ([a46cd2d](https://github.com/houfio/hactl/commit/a46cd2db11bcbf694f04c8063bd3f38769e8c325))
* add history, logbook and traces ([78db54a](https://github.com/houfio/hactl/commit/78db54afa6d223dec16ab9ea0d0d07ec1fa5aff1))
* add snapshot and diff ([1b9c379](https://github.com/houfio/hactl/commit/1b9c379ca3b6960caf49681ae128c3e150b7de3d))
* add watch ([badec08](https://github.com/houfio/hactl/commit/badec08afcbb751cd950f66f52695f29d04084fb))


### Bug Fixes

* align command behavior with OpenSpec ([#52](https://github.com/houfio/hactl/issues/52)) ([3d2ae71](https://github.com/houfio/hactl/commit/3d2ae71921733c0d6e56c1392a9847d6b894e39c))

## [0.10.0](https://github.com/houfio/hactl/compare/v0.9.0...v0.10.0) (2026-12-05)


### Features

* **contexts:** select context and token through HACTL_CONTEXT and HACTL_TOKEN ([5f2057a](https://github.com/houfio/hactl/commit/5f2057adf47e2638620f4395f09ada815b7f34c0))
* **diagnostics:** add get integrations, get repairs, check and diagnose ([94ec33b](https://github.com/houfio/hactl/commit/94ec33b2c4f2072cd99b0444a3d4c99111f19e86))
* **discovery:** add overview, search and related, and bound get lists ([77ea23d](https://github.com/houfio/hactl/commit/77ea23d3123a6626f75017c2be4f721940fa5c48))


### Bug Fixes

* align diagnostics code and main specs after archive ([#26](https://github.com/houfio/hactl/issues/26)) ([9bdf88b](https://github.com/houfio/hactl/commit/9bdf88b9538e42a92576ea0c40755d79a9a4d831))
* **discovery:** align state filtering and CLI documentation ([#33](https://github.com/houfio/hactl/issues/33)) ([c3f69eb](https://github.com/houfio/hactl/commit/c3f69eb01f05f1b72ba2f1587f3a74775d95744e))

## [0.9.0](https://github.com/houfio/hactl/compare/v0.8.0...v0.9.0) (2026-12-05)


### Features

* **call:** add --dry-run to preview what a call targets ([8028288](https://github.com/houfio/hactl/commit/80282888b11bcbc0446936e41c18c499c84d259f))


### Bug Fixes

* **config:** validate settings before context mutations ([#18](https://github.com/houfio/hactl/issues/18)) ([5027250](https://github.com/houfio/hactl/commit/5027250c416bc10b0b34ec87f04be9eeef099317))
* **connections:** classify malformed replies and transport failures ([#19](https://github.com/houfio/hactl/issues/19)) ([4b50b1b](https://github.com/houfio/hactl/commit/4b50b1b6c7dd3e5f4f8333b5b150cb0f818b2a1b))
* **redaction:** redact encoded and full-segment URL credentials ([#16](https://github.com/houfio/hactl/issues/16)) ([22c22c4](https://github.com/houfio/hactl/commit/22c22c4ed5f8df7ae4bb20df05a7fab1b3dd988f))
* **redaction:** redact the active token on every output path ([#15](https://github.com/houfio/hactl/issues/15)) ([f293a9d](https://github.com/houfio/hactl/commit/f293a9d46993152e3e95f82221cb50f2e005416a))
* **upgrade:** report staging failures and handle child stdin closure ([#17](https://github.com/houfio/hactl/issues/17)) ([a44c2e4](https://github.com/houfio/hactl/commit/a44c2e4125ba48166a9a5f446a1296ae3e3ae211))
* **ws:** fail only the rejected command, not the whole session ([f6bf14a](https://github.com/houfio/hactl/commit/f6bf14aad876256ec1d39e15f52ac3274849d157))


### Performance Improvements

* run independent requests side by side in call, query and logs ([2acd3bf](https://github.com/houfio/hactl/commit/2acd3bf22de9521a3a3ee6d19f19cb4ef683f22e))

## [0.8.0](https://github.com/houfio/hactl/compare/v0.7.0...v0.8.0) (2026-12-03)


### ⚠ BREAKING CHANGES

* `hactl call` refuses services that require a response; run them with `hactl query`.

### Features

* add floors and labels ([7499658](https://github.com/houfio/hactl/commit/749965844317b4c363d00ca80397da16685f9ef6))
* add query and keep call for changes ([9625fe5](https://github.com/houfio/hactl/commit/9625fe54ffa97dfd0421a49e93280d4fbc0deeb7))
* add template ([50957af](https://github.com/houfio/hactl/commit/50957af56f56abed5b657a9f76875a715f8b65ac))

## [0.7.0](https://github.com/houfio/hactl/compare/v0.6.0...v0.7.0) (2026-12-03)


### ⚠ BREAKING CHANGES

* some values printed before are now REDACTED, and a context url holding a user name or password is rejected.

### Features

* add logs and redact everything from the instance ([9fc8a53](https://github.com/houfio/hactl/commit/9fc8a539c1b8681a0cd12b6da14b104314e54e13))


### Bug Fixes

* **ctx:** require an http or https context URL ([4db57ba](https://github.com/houfio/hactl/commit/4db57ba7ea902c7f8a9f088af5983c5a7e9927a3))


### Performance Improvements

* upgrade to arktype 3 and precompile schemas ([6c2fc46](https://github.com/houfio/hactl/commit/6c2fc4643b17ddc5f6883358cf23797b479e76cd))

## [0.6.0](https://github.com/houfio/hactl/compare/v0.5.0...v0.6.0) (2026-12-02)


### Features

* publish releases to npm ([d2b1e9b](https://github.com/houfio/hactl/commit/d2b1e9bdee3d851d98a3bc71e1aade7337c550a5))


### Bug Fixes

* **call:** fail with not_found on a target that does not exist ([bfeb060](https://github.com/houfio/hactl/commit/bfeb0605a5ad7d0aeb720dbefca13d0755ac04d4))
* **call:** fail with timeout when a sent call gets no answer ([1b2b6f7](https://github.com/houfio/hactl/commit/1b2b6f70d4c7cd666d5e80d2bed2d4ab13b7267f))
* **call:** print the attributes a call changed ([141ae51](https://github.com/houfio/hactl/commit/141ae5118ecb911d00b1673868127040ffecc152))
* **cli:** say that homeassistant services reject --entity all ([dae2b21](https://github.com/houfio/hactl/commit/dae2b213ab94f7e156616b1ad990b1ec33c1012a))
* **get:** hint at --domain when a service id is a domain ([a97b1f9](https://github.com/houfio/hactl/commit/a97b1f9f237a168803a6ba119e8d037b9f39d5ad))
* **get:** take service names and descriptions from translations ([4d9fda2](https://github.com/houfio/hactl/commit/4d9fda2ab22ae24837d10f80478f45eff515f981))
* redact credentials from Home Assistant data ([14916fe](https://github.com/houfio/hactl/commit/14916fe03e5f96dbcc9ee283d9b0aba4fbc880c5))

## [0.5.0](https://github.com/houfio/hactl/compare/v0.4.0...v0.5.0) (2026-12-02)


### Features

* call services and list them ([86a28fc](https://github.com/houfio/hactl/commit/86a28fc2dd352fe2eda5205085cec46b1c2260bc))

## [0.4.0](https://github.com/houfio/hactl/compare/v0.3.0...v0.4.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* verify only the active context

### Features

* add ctx use --project ([af0ae84](https://github.com/houfio/hactl/commit/af0ae8440362540ce08fea883e9601e256b27c19))
* verify only the active context ([cb06ca1](https://github.com/houfio/hactl/commit/cb06ca1df9c2a4b4dc38146162177fbc1c961874))

## [0.3.0](https://github.com/houfio/hactl/compare/v0.2.0...v0.3.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* exit with stricli's argument code for every usage_error
* leave active out of inactive context entries

### Features

* include integrations in entity and device lists ([11dce9d](https://github.com/houfio/hactl/commit/11dce9d8a161c9207f033e622dbacbecdefd18d2))
* mark whether an entity's area is its own or its device's ([107334c](https://github.com/houfio/hactl/commit/107334c4e2954cf1e96b030ab49d6c08b06a3c1e))


### Bug Fixes

* exit with stricli's argument code for every usage_error ([d4551c4](https://github.com/houfio/hactl/commit/d4551c4223d3b8e006a310a720e97f90c72dc3f6))
* fail with not_found for filter values that do not exist ([45fef95](https://github.com/houfio/hactl/commit/45fef950f3c65bf09312169d7c4eac4acde305b0))
* leave active out of inactive context entries ([4e8aa4d](https://github.com/houfio/hactl/commit/4e8aa4dcae1b8d9b627458d06c6da9080854a495))
* name the cause when the WebSocket cannot connect ([0f986c1](https://github.com/houfio/hactl/commit/0f986c183c9f27bd094eee1bd5f2c6e75bbdaf18))
* return an empty list for a domain no entity has ([f958ffa](https://github.com/houfio/hactl/commit/f958ffad05289f1be32cf7fd8e543ec438c75e59))

## [0.2.0](https://github.com/houfio/hactl/compare/v0.1.0...v0.2.0) (2026-12-01)


### Features

* add install script and upgrade command ([fa8fb59](https://github.com/houfio/hactl/commit/fa8fb59f685593ae587899471d997a051ba741d8))


### Bug Fixes

* rename RCODESIGN_VERSION so rcodesign doesn't read it as config ([ee90ae2](https://github.com/houfio/hactl/commit/ee90ae299ddcfbe23565ac91aa8a76e9df7c1725))

## 0.1.0 (2026-12-01)


### ⚠ BREAKING CHANGES

* --context and HACTL_CONTEXT are no longer supported.
* contexts.json uses install: { type, container } and a plain ssh string; configDir and all defaults are gone. --config-dir is removed, --container is required for docker, and --no-ssh is added.

### Features

* add context management ([ed96a16](https://github.com/houfio/hactl/commit/ed96a1611e2e1d6d688b7c683bfaff53ff610a15))
* add ctx verify and make ssh optional ([90a262e](https://github.com/houfio/hactl/commit/90a262ef89e8f40ccad92e7490535f0f867a8774))
* add get entities, devices and areas ([6da7842](https://github.com/houfio/hactl/commit/6da7842e3e927e7639234d93deb6e5ecbde07f52))
* release standalone binaries and add --version ([2fcf696](https://github.com/houfio/hactl/commit/2fcf696aa09153dc9b94b91ec913affe2bec1fe4))
* select the context only through config files ([2f5292c](https://github.com/houfio/hactl/commit/2f5292cc987432ed0291e44d206d235321ea2aaf))
* simplify context commands and shape ([fe8d891](https://github.com/houfio/hactl/commit/fe8d8916138a52958d77654814f7cad556043fa8))


### Bug Fixes

* make error hints short and only show them when needed ([f29b896](https://github.com/houfio/hactl/commit/f29b896d03ec7b651d0268590adfcadc0329eef8))
