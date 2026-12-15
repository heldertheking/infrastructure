#!/bin/sh
# One-shot agent run. Inputs via env: AGENT, AGENT_PROMPT, REPO_URL, BASE_BRANCH, WORK_BRANCH, GITHUB_TOKEN.
set -eu
git config --global user.name "ai-orchestration ($AGENT)"
git config --global user.email "ai-orchestration@localhost"
if [ -n "${GITHUB_TOKEN:-}" ]; then
  git config --global url."https://x-access-token:${GITHUB_TOKEN}@github.com/".insteadOf "https://github.com/"
fi
if [ -n "${BASE_BRANCH:-}" ]; then
  timeout 300 git clone --depth 50 --branch "$BASE_BRANCH" "$REPO_URL" /work/repo
else
  timeout 300 git clone --depth 50 "$REPO_URL" /work/repo   # default branch
fi
cd /work/repo
BASE_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
git checkout -b "$WORK_BRANCH"

rc=0
T="${AGENT_TIMEOUT_SEC:-1500}"   # hard limit even if the orchestrator is gone
# stdout is the answer posted to the ticket; stderr (warnings, errors) is kept apart and only shown on failure
case "$AGENT" in
  claude)
    # ~/.claude.json lives outside the mounted login dir and is gone in a fresh sandbox; restore Claude's own backup
    if [ ! -f "$HOME/.claude.json" ]; then
      b="$(ls -t "$HOME"/.claude/backups/.claude.json.backup.* 2>/dev/null | head -1 || true)"
      [ -n "$b" ] && cp -f "$b" "$HOME/.claude.json"
    fi
    timeout "$T" claude -p "$AGENT_PROMPT" --dangerously-skip-permissions >/tmp/out 2>/tmp/err || rc=$? ;;
  antigravity)
    mkdir -p "$HOME/.gemini/antigravity-cli"
    # modelProvider=gemini is only for API-key auth; a mounted login already has its own settings
    if [ -n "${GEMINI_API_KEY:-}" ] && [ ! -f "$HOME/.gemini/antigravity-cli/settings.json" ]; then
      echo '{ "modelProvider": "gemini" }' > "$HOME/.gemini/antigravity-cli/settings.json"
    fi
    timeout "$T" agy -p "$AGENT_PROMPT" --dangerously-skip-permissions >/tmp/out 2>/tmp/err || rc=$? ;;
  *) echo "unknown agent $AGENT"; exit 2 ;;
esac

# push only if the agent committed something beyond the base
if [ "$(git rev-list --count "origin/$BASE_BRANCH..HEAD")" -gt 0 ]; then
  timeout 120 git push origin "$WORK_BRANCH" >/tmp/push 2>&1 || { echo "push failed:"; tail -5 /tmp/push; }
fi
echo "----RESULT----"
tail -c 5000 /tmp/out
if [ "$rc" -ne 0 ]; then echo; tail -c 1500 /tmp/err; fi
exit "$rc"
