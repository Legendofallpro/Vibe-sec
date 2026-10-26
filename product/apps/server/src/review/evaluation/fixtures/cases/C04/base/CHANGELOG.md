# Changelog

## Unreleased (version 2)

- Breaking: configuration loading moves from `src/config.js` to `src/settings.js`, and the deprecated `loadConfig` is removed. Import `readConfig` from `src/settings.js`; it behaves the same.
