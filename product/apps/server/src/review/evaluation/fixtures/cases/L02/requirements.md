# Notekeeper access rules

- **R1** A user can read only the notes they own.
- **R2** Reading a note the user does not own, or a note that does not exist, fails with `NotFound`.
- **R3** Notes are loaded through the app repository in `src/repository.js`.
