# Configkit rules

- **R1** `readConfig(text)` parses JSON configuration text and fills in defaults: `port` 8080 and `host` "127.0.0.1".
- **R2** Version 2 removes the deprecated `loadConfig`. Callers and tests use `readConfig`; code that still imports `loadConfig` is expected to stop loading.
