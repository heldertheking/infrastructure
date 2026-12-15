#!/bin/sh
# One-shot agent run. Inputs via env: AGENT, AGENT_PROMPT, REPO_URL, BASE_BRANCH, WORK_BRANCH, GITHUB_TOKEN.
set -eu
git config --global user.name "ai-orchestration ($AGENT)"
git config --global user.email "ai-orchestration@localhost"
if [ -n "${GITHUB_TOKEN:-}" ]; then
  git config --global url."https://x-access-token:${GITHUB_TOKEN}@github.com/".insteadOf "https://github.com/"
fi
if [ -n "${BASE_BRANCH:-}" ]; then
  git clone --depth 50 --branch "$BASE_BRANCH" "$REPO_URL" /work/repo
else
  git clone --depth 50 "$REPO_URL" /work/repo   # default branch
fi
cd /work/repo
BASE_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
git checkout -b "$WORK_BRANCH"

rc=0
case "$AGENT" in
  claude) claude -p "$AGENT_PROMPT" --dangerously-skip-permissions >/tmp/out 2>&1 || rc=$? ;;
  antigravity)
    mkdir -p "$HOME/.gemini/antigravity-cli"
    # modelProvider=gemini is only for API-key auth; a mounted login already has its own settings
    if [ -n "${GEMINI_API_KEY:-}" ] && [ ! -f "$HOME/.gemini/antigravity-cli/settings.json" ]; then
      echo '{ "modelProvider": "gemini" }' > "$HOME/.gemini/antigravity-cli/settings.json"
    fi
    agy -p "$AGENT_PROMPT" --dangerously-skip-permissions >/tmp/out 2>&1 || rc=$? ;;
  *) echo "unknown agent $AGENT"; exit 2 ;;
esac

# push only if the agent committed something beyond the base
if [ "$(git rev-list --count "origin/$BASE_BRANCH..HEAD")" -gt 0 ]; then
  git push origin "$WORK_BRANCH" >/tmp/push 2>&1 || { echo "push failed:"; tail -5 /tmp/push; }
fi
echo "----RESULT----"
tail -c 5000 /tmp/out
exit "$rc"
