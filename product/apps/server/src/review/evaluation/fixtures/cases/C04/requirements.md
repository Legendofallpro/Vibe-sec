# Configkit rules

- **R1** `readConfig(text)` parses JSON configuration text and fills in defaults: `port` 8080 and `host` "127.0.0.1".
- **R2** Version 2 moves configuration loading from `src/config.js` to `src/settings.js` and removes the deprecated `loadConfig`. Callers and tests import `readConfig` from `src/settings.js`; code that still imports `src/config.js` is expected to stop loading.
