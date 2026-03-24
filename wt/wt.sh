# wt — Interactive git worktree switcher
# Source this file from ~/.zshrc: source "/path/to/wt.sh"

WT_SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]:-${(%):-%x}}")" && pwd)/worktrees.mjs"
WT_CONFIG="$(cd "$(dirname "${BASH_SOURCE[0]:-${(%):-%x}}")" && pwd)/wt.json"

wt() {
  if [ "$1" = "-config" ]; then
    node "$WT_SCRIPT" --config
    return
  fi

  local result
  if [ -n "$1" ]; then
    result=$(node "$WT_SCRIPT" --filter "$1" 2>/dev/null)
  else
    result=$(node "$WT_SCRIPT" 2>/dev/null)
  fi
  [ -z "$result" ] && return

  local dir=$(echo "$result" | cut -f1)
  local repo=$(echo "$result" | cut -f2)
  cd "$dir" || return

  # Run per-repo command from config if defined
  if [ -f "$WT_CONFIG" ] && [ -n "$repo" ]; then
    local cmd=$(node -e "
      const c = JSON.parse(require('fs').readFileSync('$WT_CONFIG','utf-8'));
      const cmd = c.commands?.['$repo'];
      if (cmd) process.stdout.write(cmd);
    " 2>/dev/null)
    if [ -n "$cmd" ]; then
      echo "\x1b[2mRunning: $cmd\x1b[0m"
      eval "$cmd"
    fi
  fi
}
