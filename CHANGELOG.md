# Changelog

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
