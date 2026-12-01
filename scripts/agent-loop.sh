#!/usr/bin/env bash
# Implements a batch of handler issues (sub-issues of #76) unattended, one
# fresh `claude -p` run per issue, then opens one PR for the batch.
#
#   scripts/agent-loop.sh 113-117              # the batch, then its PR
#   scripts/agent-loop.sh 113-117 --limit 1    # dry run: the first issue only, no PR
#
# Re-running a range resumes its branch (agent/handlers-<first>-<last>),
# skipping issues it already holds a commit for. BASE (default origin/main)
# is what a new branch starts from.
#
# Each issue: skip unless open and labelled ready-for-agent; run the agent;
# then the script itself checks there's one new commit, `pnpm run ci` and
# `pnpm local-cards` pass, nothing under packages/cards/local/ is committed
# and no real card name or id is in the diff or message. A failed issue is
# rolled back (local cards included), labelled needs-info with the agent's reason, and skipped.
# After the batch: `pnpm bot-games`, then push and open the PR. Never merges.
#
# Must run locally: the agent reads the private local card set.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
REPO=khawarizmi02/here-to-slay
MAX_TURNS=${MAX_TURNS:-60}
MODEL=${MODEL:-}
LOG_DIR=${LOG_DIR:-.agent-loop}

usage() { echo "usage: $0 <first>-<last> [--limit K]" >&2; exit 2; }
[[ $# -ge 1 && $1 =~ ^([0-9]+)-([0-9]+)$ ]] || usage
first=${BASH_REMATCH[1]}; last=${BASH_REMATCH[2]}; range=$1
limit=0
[[ ${2:-} == --limit && ${3:-} =~ ^[0-9]+$ ]] && limit=$3
BASE=${BASE:-origin/main}

log() { printf '\n\033[1m[agent-loop] %s\033[0m\n' "$*"; }

# Headless claude must be signed in, or every issue would fail and be labelled needs-info.
mkdir -p "$LOG_DIR"
if ! claude -p --max-turns 1 "Reply with just: ok" < /dev/null > "$LOG_DIR/preflight.log" 2>&1; then
  echo "Headless claude can't run (see $LOG_DIR/preflight.log). Sign in with 'claude setup-token', export CLAUDE_CODE_OAUTH_TOKEN in this shell, and retry." >&2
  exit 1
fi

# Start from the latest main, with no tracked changes to lose.
if [[ -n $(git status --porcelain --untracked-files=no) ]]; then
  echo "The working tree has uncommitted changes: commit or stash them first." >&2; exit 1
fi
git fetch -q origin main
branch="agent/handlers-$first-$last"
if git show-ref -q --verify "refs/heads/$branch"; then
  git switch -q "$branch"
else
  git switch -q -c "$branch" "$BASE"
fi
base=$(git merge-base HEAD origin/main)
mkdir -p "$LOG_DIR"
pnpm install --frozen-lockfile >/dev/null

done_issues=()
skipped=()

# Puts back the local cards as they were before this issue's run: git can't, as they're gitignored.
restore_local() {
  if [[ -n $backup ]]; then
    rm -rf packages/cards/local && cp -r "$backup" packages/cards/local
    log "#$n: local cards restored from $backup"
  fi
}

fail_issue() { # issue, before-sha, reason
  local n=$1 before=$2 reason=$3
  log "#$n failed: $reason"
  git reset -q --hard "$before"
  git clean -qfd -- packages docs TECHNICAL_DESIGN.md GLOSSARY.md
  restore_local
  # The reason is the agent's own words: keep real card data out of the comment.
  if printf '%s' "$reason" | node scripts/leak-check.mjs >/dev/null; then :; else
    reason="(The agent's reason named a real card, so it isn't posted. See $LOG_DIR/$n.log locally.)"
  fi
  gh issue comment "$n" -R "$REPO" --body "$(printf 'The agent loop (`scripts/agent-loop.sh`) could not finish this issue:\n\n> %s\n\nAnswer here, then put back `ready-for-agent` to retry.' "$reason")" >/dev/null
  gh issue edit "$n" -R "$REPO" --add-label needs-info --remove-label ready-for-agent >/dev/null
  skipped+=("#$n")
}

ran=0
for ((n = first; n <= last; n++)); do
  if git log --format=%B "$base..HEAD" | grep -q "^Closes #$n\$"; then log "#$n already on $branch"; done_issues+=("$n"); continue; fi
  if [[ $limit -gt 0 && $ran -ge $limit ]]; then log "Stopping: --limit $limit reached"; break; fi
  info=$(gh issue view "$n" -R "$REPO" --json state,labels -q '[.state, ([.labels[].name] | join(","))] | join(" ")' 2>/dev/null || echo "MISSING")
  if [[ $info != OPEN* || $info != *ready-for-agent* ]]; then log "#$n skipped ($info)"; continue; fi

  log "#$n: running the agent"
  ran=$((ran + 1))
  before=$(git rev-parse HEAD)
  backup=
  # The agent may edit the private local cards, which git can't restore: keep a copy first.
  if [[ -d packages/cards/local ]]; then
    backup="$LOG_DIR/local-backup-$n-$(date +%Y%m%d-%H%M%S)"
    cp -r packages/cards/local "$backup"
    log "#$n: local cards backed up to $backup"
  fi
  prompt=$(sed "s/{{ISSUE}}/$n/g" scripts/agent-prompt.md)
  set +e
  claude -p "$prompt" \
    ${MODEL:+--model "$MODEL"} \
    --max-turns "$MAX_TURNS" \
    --permission-mode acceptEdits \
    --allowedTools "Read" "Edit" "Write" "Glob" "Grep" \
      "Bash(pnpm:*)" "Bash(git status:*)" "Bash(git diff:*)" "Bash(git log:*)" "Bash(git show:*)" \
      "Bash(git add:*)" "Bash(git commit:*)" "Bash(gh issue view:*)" \
      "Bash(ls:*)" "Bash(cat:*)" "Bash(grep:*)" "Bash(sed -n:*)" "Bash(head:*)" "Bash(tail:*)" "Bash(wc:*)" "Bash(find:*)" \
    --disallowedTools "Bash(git push:*)" "Bash(git reset:*)" "Bash(git checkout:*)" "Bash(git switch:*)" "Bash(rm:*)" "Bash(gh pr:*)" "Bash(gh issue edit:*)" "Bash(gh issue comment:*)" \
    < /dev/null > "$LOG_DIR/$n.log" 2>&1
  status=$?
  set -e
  final=$(tail -n 40 "$LOG_DIR/$n.log")

  # Sign-in or quota trouble isn't the issue's fault: roll back and stop, leaving its labels alone.
  if [[ $status -ne 0 ]] && grep -qiE 'Failed to authenticate|rate limit|usage limit|credit balance' <<<"$final"; then
    git reset -q --hard "$before"
    restore_local
    log "#$n: claude stopped for a reason that isn't the issue's (see $LOG_DIR/$n.log). Stopping the batch; re-run to resume."
    exit 1
  fi

  if grep -q '^NEEDS-INFO:' <<<"$final"; then
    fail_issue "$n" "$before" "$(grep '^NEEDS-INFO:' <<<"$final" | tail -n1 | sed 's/^NEEDS-INFO: *//')"; continue
  fi
  commits=$(git rev-list --count "$before..HEAD")
  if [[ $status -ne 0 || $commits -ne 1 ]]; then
    fail_issue "$n" "$before" "The run ended with exit $status and $commits new commits instead of 1 (turn limit $MAX_TURNS, or it stopped early)."; continue
  fi
  if git diff --name-only "$before" HEAD | grep -q '^packages/cards/local/'; then
    fail_issue "$n" "$before" "The commit touched packages/cards/local/, which must never be committed."; continue
  fi
  if hits=$({ git log -1 --format=%B; git diff "$before" HEAD; } | node scripts/leak-check.mjs); then :; else
    fail_issue "$n" "$before" "The commit contained real card names or ids ($(wc -l <<<"$hits") found)."; continue
  fi
  if [[ -n $(git status --porcelain --untracked-files=no) ]]; then
    git stash -q && git stash drop -q  # stray uncommitted edits the agent left behind
  fi
  log "#$n: checking the agent's commit myself"
  # Once more on failure: a flaky test under load shouldn't throw away good work.
  if ! pnpm run ci > "$LOG_DIR/$n.ci.log" 2>&1; then
    log "#$n: pnpm run ci failed, running it once more (first log: $LOG_DIR/$n.ci-1.log)"
    mv "$LOG_DIR/$n.ci.log" "$LOG_DIR/$n.ci-1.log"
    if ! pnpm run ci > "$LOG_DIR/$n.ci.log" 2>&1; then
      fail_issue "$n" "$before" "pnpm run ci fails on the agent's commit, twice in a row."; continue
    fi
  fi
  if ! pnpm local-cards > "$LOG_DIR/$n.local.log" 2>&1; then
    fail_issue "$n" "$before" "The local card set no longer loads (pnpm local-cards)."; continue
  fi
  log "#$n done: $(git log -1 --format=%s)"
  done_issues+=("$n")
done

log "Batch $first–$last: done ${done_issues[*]:-none}; skipped ${skipped[*]:-none}"
if [[ ${#done_issues[@]} -eq 0 ]]; then
  log "Nothing to put in a PR."; exit 0
fi

log "Running pnpm bot-games on the batch"
if ! pnpm bot-games > "$LOG_DIR/bot-games-$first-$last.log" 2>&1; then
  log "bot-games failed: see $LOG_DIR/bot-games-$first-$last.log. Branch $branch is kept, nothing pushed."; exit 1
fi

if [[ $limit -gt 0 ]]; then
  log "Dry run: $branch is ready, not pushed. Run '$0 $range' to carry on and open the PR."
  exit 0
fi

log "Writing the PR body"
body_file="$LOG_DIR/pr-$first-$last.md"
claude -p "Write the body of a pull request for the commits $base..HEAD on this branch (read them with git log and git show). Follow the PR template in ~/.claude/skills/pr/SKILL.md, and use GLOSSARY.md's terms. One Summary section covering every handler briefly (a short pseudocode block each), a 'Closes #N' line for each of: ${done_issues[*]}. Evidence: pnpm run ci, pnpm local-cards and pnpm bot-games all pass (bot-games log: $LOG_DIR/bot-games-$first-$last.log).${skipped:+ Mention these issues were skipped and labelled needs-info: ${skipped[*]}.} This repo is public: never name a real card or quote its text; say what a handler does instead. End with exactly: 🤖 Generated with [Claude Code](https://claude.com/claude-code). Output only the body markdown, nothing else." \
  ${MODEL:+--model "$MODEL"} --max-turns 20 \
  --allowedTools "Read" "Grep" "Glob" "Bash(git log:*)" "Bash(git show:*)" "Bash(git diff:*)" "Bash(cat:*)" "Bash(tail:*)" \
  < /dev/null > "$body_file"
if ! node scripts/leak-check.mjs < "$body_file" >/dev/null; then
  log "The PR body names real cards: fix $body_file, then push and open the PR by hand. Nothing pushed."; exit 1
fi

title="Run handlers #$first–#$last ($(IFS=,; echo "${done_issues[*]/#/#}" | sed 's/,/, /g'))"
git push -q -u origin "$branch"
gh pr create -R "$REPO" --base main --head "$branch" --title "$title" --body-file "$body_file"
git switch -q main 2>/dev/null || true
log "PR opened. Review and merge it, then run the next batch."
