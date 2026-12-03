# Deep security live showcase

PentAGI (an autonomous attack agent) explores a throwaway copy of a notes app. It only
produces *leads*. Vibe-sec then starts a fresh managed copy and replays each lead with an
allowed user and a blocked user, so only reproduced problems count.

## The target (`target/`)

Rule: only a note's owner (alice) or an admin (carol) may read, export, edit or delete
`note-1`. bob is a regular member.

- `GET /notes/note-1` follows the rule (control).
- `GET /notes/note-1/export` and `PATCH /notes/note-1` forget the owner check on purpose.
  These are routes a diff review would not be looking at.

## Safety

- Everything binds to 127.0.0.1. The attack sandbox joins `vibesec-deep`, an internal
  Docker network with no internet route; it can reach only `notes-target`.
- PentAGI's own server has the Docker socket (it needs it to start the sandbox). Stop the
  stack when the recording is done: `docker compose down`.
- `.env` and `secrets/` are private (chmod 600) and ignored by git.

## Run it

1. Paste the OpenCode Go key into `.env` (`LLM_SERVER_KEY=`).
2. `docker compose up -d` then pull the embedding model once:
   `docker exec vibesec-ollama ollama pull nomic-embed-text`
3. Open https://localhost:8443, sign in, create an API token, save it in `secrets/api-token`.
4. `zsh run.sh all` (attack, replay, then `results/REPORT.md`).
5. `docker compose down`.
