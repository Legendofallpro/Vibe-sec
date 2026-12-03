#!/bin/zsh
# Run this YOURSELF after renewing the OpenCode Go key (`opencode auth login` → OpenCode Go).
# It rebuilds the Go-only copy of your OpenCode database that the live end-to-end test uses
# (see product/docs/operations/review-validation.md). Nothing is printed from the database.
set -eu
ROOT="${0:A:h:h}"
for W in vibe-sec-int vibe-sec-stage; do
  P="$ROOT/.worktrees/$W/.superpowers/sdd/t3-review-e2e-runs/go-account"
  mkdir -p "$P" && chmod 700 "$P"
  rm -f "$P/account.db"
  sqlite3 -readonly ~/.local/share/opencode/opencode.db ".backup '$P/account.db'"
  chmod 600 "$P/account.db"
  for t in $(sqlite3 "$P/account.db" "select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not in ('credential','migration');"); do
    sqlite3 "$P/account.db" "delete from \"$t\";"
  done
  sqlite3 "$P/account.db" "delete from credential where integration_id != 'opencode-go'; vacuum;"
  echo "refreshed $W"
done
echo "Checking the key works:"
cd /tmp && echo "Reply with the single word OK." | opencode run --standalone -m opencode-go/deepseek-v4.1-flash 2>&1 | tail -2
