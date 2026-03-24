# wt — Interactive Git Worktree Switcher

A terminal tool for navigating git worktrees across multiple repositories using [fzf](https://github.com/junegunn/fzf).

## Features

- **Interactive fuzzy picker** — browse all worktrees across all repos with fzf
- **Live refresh** — the list updates automatically when worktrees are created or removed (via `fs.watch` on FSEvents, no polling)
- **Repo filtering** — `wt frontend` shows only worktrees for repos matching that prefix
- **Color-coded output** — repo names (cyan), branches (green), directories (magenta), base repos (dim + yellow tag)
- **Active worktree highlight** — the worktree matching your current directory is marked with a bold `▸`
- **Sorted by recency** — worktrees with the most recent commits appear first
- **Per-repo commands** — configure commands (e.g. `pnpm i && pnpm start`) that run automatically after switching to a worktree
- **Interactive config editor** — `wt -config` lets you browse repos and set commands via a TUI

## Prerequisites

- **Node.js** >= 18
- **[fzf](https://github.com/junegunn/fzf)** >= 0.50
- **Git** with worktree support

## Setup

### 1. Directory structure

The script expects this layout (paths are configurable in the source):

```
parent/
├── repos/           # bare or regular git checkouts (read-only references)
│   ├── frontend/
│   ├── api/
│   └── ...
├── worktrees/       # where git worktree add places new worktrees
└── wt/
    ├── worktrees.mjs
    ├── wt.json       # your config (git-ignored)
    └── wt.example.json
```

### 2. Shell integration

Add to your `~/.zshrc` (or `~/.bashrc`):

```bash
WT_SCRIPT="/path/to/wt/worktrees.mjs"
WT_CONFIG="/path/to/wt/wt.json"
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
```

### 3. Config file

Copy the example and edit:

```bash
cp wt.example.json wt.json
```

Or use the interactive editor:

```bash
wt -config
```

## Usage

| Command | Description |
|---|---|
| `wt` | Show all worktrees across all repos |
| `wt frontend` | Show only worktrees for repos starting with "frontend" |
| `wt ai` | Show only worktrees for repos starting with "ai" |
| `wt -config` | Open the interactive config editor |

### Inside the picker

| Key | Action |
|---|---|
| Type | Fuzzy filter the list |
| `Enter` | Select worktree and cd into it |
| `Ctrl-R` | Force refresh the list |
| `Esc` | Cancel |

### Config editor (`wt -config`)

| Key | Action |
|---|---|
| `Enter` | Select repo to edit its command |
| `Esc` (in repo list) | Exit config editor |
| `Esc` (in command input) | Go back to repo list |
| `Enter` (in command input) | Save command (empty input removes it) |

## Config format

`wt.json` defines commands that run after switching to a worktree:

```json
{
  "commands": {
    "frontend": "pnpm i && pnpm start",
    "api": "bundle install && rails s"
  }
}
```

Keys are repo directory names (matching folder names in `repos/`). The command runs in the selected worktree's directory after `cd`.

## How live refresh works

When the fzf picker is open, a background Node process watches:

- `repos/*/.git/worktrees/` — git's internal worktree metadata directories
- `worktrees/` — the directory where worktree checkouts live

Watching is non-recursive (only reacts to direct child additions/removals) and uses macOS FSEvents via Node's `fs.watch()`. When a change is detected, it posts a reload command to fzf's `--listen` HTTP API. The watcher exits automatically when fzf closes.
