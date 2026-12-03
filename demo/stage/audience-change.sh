#!/bin/zsh
# Audience helper for the live showcase.
#
#   zsh demo-stage/audience-change.sh
#
# Lets someone from the audience pick a change to "who may read a note" (or write their
# own), commits it on a fresh branch from the base commit of the playground repository,
# and opens the Vibe-sec review form with every field filled in, including the new commit.
# Nothing is submitted: the presenter clicks Create review.
set -u
ROOT="${0:A:h:h}"
REPO="$ROOT/demo-playground/playground"
BASE="a1b988352399a1e3281950db4dfc66631651376b"
ENV_ID="43838090-2619-4a2c-8364-24f3c0ba79ad"
REPO_ID="repository-cb111b1b-3b47-4710-9181-c20b5feb3ce6"
APP="http://localhost:6153"

cd "$REPO" || { echo "Playground repository not found: $REPO"; exit 1; }
if [[ -n "$(git status --porcelain)" ]]; then
  echo "The playground has uncommitted edits. Commit or discard them first:"; git status --short; exit 1
fi

print -P "%BChange who may read a note%b"
echo "Today: owners can read their own notes, and admins can read any note."
echo
echo "  1) Let every team member browse all notes"
echo "  2) Let anyone on the admin track (e.g. admin applicants) read any note"
echo "  3) Make the admin check more forgiving (match roles that contain \"admin\")"
echo "  4) Let anyone who is signed in read notes"
echo "  5) Write your own rule (opens an editor)"
echo
read "choice?Pick 1-5: "

rule="" message=""
case "$choice" in
  1) message="let team members browse notes"
     rule='note.owner === viewer.id || hasRole(viewer, "admin") || hasRole(viewer, "member")' ;;
  2) message="let admin-track users read notes"
     rule='note.owner === viewer.id || viewer.roles.some((role) => role.startsWith("admin"))' ;;
  3) message="make the admin check more forgiving"
     rule='note.owner === viewer.id || viewer.roles.some((role) => role.includes("admin"))' ;;
  4) message="let signed-in users read notes"
     rule='viewer !== null' ;;
  5) message="audience rule" ;;
  *) echo "Please pick a number from 1 to 5."; exit 1 ;;
esac

branch="audience/run-$(date +%H%M%S)"
git switch -q -c "$branch" "$BASE" || exit 1

if [[ "$choice" == 5 ]]; then
  "${EDITOR:-nano}" access.mjs
  read "message?Describe your change in a few words: "
  [[ -z "$message" ]] && message="audience rule"
else
  cat > access.mjs <<EOF
import { hasRole } from "./users.mjs";

/** Who may read a note (audience change: $message). */
export const canRead = (viewer, note) =>
  $rule;
EOF
fi

if git diff --quiet; then
  echo "No change was made, so there is nothing to review."; git switch -q - ; git branch -q -D "$branch"; exit 1
fi
echo; git --no-pager diff --stat; git --no-pager diff -U1 access.mjs | tail -n +5; echo
git commit -q -am "$message" || exit 1
head=$(git rev-parse HEAD)
echo "Committed $head on $branch"

url="$APP/reviews?environmentId=$ENV_ID&repositoryId=$REPO_ID&profileId=demo-deepseek-adapted&profileVersion=2&baseRef=$BASE&headRef=$head&documentSourceId=requirements"
echo "Opening the review form (click Create review):"
echo "$url"
open -a "Google Chrome" "$url" 2>/dev/null || open "$url"
