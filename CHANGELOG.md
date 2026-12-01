# Changelog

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
