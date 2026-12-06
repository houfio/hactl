# Changelog

## [0.12.0](https://github.com/houfio/hactl/compare/v0.11.0...v0.12.0) (2026-12-06)


### ⚠ BREAKING CHANGES

* **rollback:** require --if-hash or --if-absent guard before restoring ([#61](https://github.com/houfio/hactl/issues/61))

### Features

* **rollback:** require --if-hash or --if-absent guard before restoring ([#61](https://github.com/houfio/hactl/issues/61)) ([91d24cc](https://github.com/houfio/hactl/commit/91d24ccc3458c2620391a4f809c5205025d1e0c5))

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
