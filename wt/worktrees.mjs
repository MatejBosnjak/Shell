#!/usr/bin/env node

/**
 * Interactive git worktree switcher.
 * Scans all repos for worktrees and lets you pick one via fzf.
 * Outputs the selected worktree path to stdout (for cd integration).
 *
 * Auto-refreshes when worktrees are created or removed (via fs.watch).
 * Press ctrl-r to force a manual refresh.
 *
 * Usage:
 *   node scripts/worktrees.mjs                    # all worktrees
 *   node scripts/worktrees.mjs --filter frontend  # only frontend worktrees
 *   node scripts/worktrees.mjs --list              # plain list, no fzf
 *
 * Shell integration (add to ~/.zshrc):
 *   wt() {
 *     local dir args=()
 *     [ -n "$1" ] && args+=(--filter "$1")
 *     dir=$(node ~/Productive/work/scripts/worktrees.mjs "${args[@]}" 2>/dev/null)
 *     [ -n "$dir" ] && cd "$dir"
 *   }
 */

import { execSync, spawn } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync, statSync, watch, existsSync } from 'node:fs';
import { join, basename } from 'node:path';

const SCRIPT_PATH = new URL(import.meta.url).pathname;
const REPOS_DIR = new URL('../repos', import.meta.url).pathname;
const WORKTREES_DIR = new URL('../worktrees', import.meta.url).pathname;
const CONFIG_PATH = new URL('./wt.json', import.meta.url).pathname;
const listOnly = process.argv.includes('--list');
const listFzf = process.argv.includes('--list-fzf');
const watchMode = process.argv.includes('--watch');
const configMode = process.argv.includes('--config');
const filterIdx = process.argv.indexOf('--filter');
const repoFilter = filterIdx !== -1 ? process.argv[filterIdx + 1] : null;
const cwdIdx = process.argv.indexOf('--cwd');
const activeCwd = cwdIdx !== -1 ? process.argv[cwdIdx + 1] : process.cwd();

function getWorktrees(repoPath) {
  try {
    const output = execSync('git worktree list --porcelain', {
      cwd: repoPath,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const worktrees = [];
    let current = {};

    for (const line of output.split('\n')) {
      if (line.startsWith('worktree ')) {
        current = { path: line.slice(9) };
      } else if (line.startsWith('branch ')) {
        current.branch = line.slice(7).replace('refs/heads/', '');
      } else if (line === 'detached') {
        current.branch = '(detached)';
      } else if (line === '') {
        if (current.path) {
          worktrees.push(current);
        }
        current = {};
      }
    }

    return worktrees;
  } catch {
    return [];
  }
}

function isGitRepo(dir) {
  try {
    statSync(join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}

// ANSI color helpers
const c = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  magenta: '\x1b[35m',
  white: '\x1b[37m',
};

function getEntries() {
  const entries = [];

  for (const name of readdirSync(REPOS_DIR).sort()) {
    if (repoFilter && !name.startsWith(repoFilter)) continue;
    const repoPath = join(REPOS_DIR, name);
    if (!statSync(repoPath).isDirectory() || !isGitRepo(repoPath)) continue;

    for (const wt of getWorktrees(repoPath)) {
      const isMain = wt.path === repoPath;
      const branch = wt.branch || '???';
      const dirName = basename(wt.path);
      const isActive = activeCwd === wt.path || activeCwd.startsWith(wt.path + '/');

      // Use directory mtime for sorting — avoids spawning git per worktree
      let mtime = 0;
      try { mtime = statSync(wt.path).mtimeMs; } catch {}

      let repoCol, branchCol, dirCol;

      if (isActive) {
        const marker = `${c.bold}${c.white}▸ ${c.reset}`;
        repoCol = `${marker}${c.bold}${c.cyan}${name.padEnd(18)}${c.reset}`;
        branchCol = `${c.bold}${c.green}${branch.padEnd(45)}${c.reset}`;
        dirCol = `${c.bold}${c.white}${dirName}${c.reset}`;
      } else {
        repoCol = `  ${c.cyan}${name.padEnd(18)}${c.reset}`;
        branchCol = isMain
          ? `${c.dim}${branch.padEnd(45)}${c.reset}`
          : `${c.green}${branch.padEnd(45)}${c.reset}`;
        dirCol = isMain
          ? `${c.dim}${dirName}${c.reset} ${c.yellow}[repo]${c.reset}`
          : `${c.magenta}${dirName}${c.reset}`;
      }

      entries.push({
        display: `${repoCol} ${branchCol} ${dirCol}`,
        path: wt.path,
        repo: name,
        mtime,
      });
    }
  }

  entries.sort((a, b) => b.mtime - a.mtime);
  return entries;
}

// --list-fzf: tab-separated output for fzf
if (listFzf) {
  for (const e of getEntries()) {
    console.log(`${e.display}\t${e.path}\t${e.repo}`);
  }
  process.exit(0);
}

// --list: human-readable output
if (listOnly) {
  for (const e of getEntries()) {
    console.log(`${e.display}  →  ${e.path}`);
  }
  process.exit(0);
}

// --delete: delete a worktree with confirmation
const deleteIdx = process.argv.indexOf('--delete');
if (deleteIdx !== -1) {
  const wtPath = process.argv[deleteIdx + 1];
  if (!wtPath) {
    process.stderr.write(`${c.yellow}No worktree path provided.${c.reset}\n`);
    process.exit(1);
  }

  // Find the repo this worktree belongs to
  const repoName = readdirSync(REPOS_DIR).find((name) => {
    const repoPath = join(REPOS_DIR, name);
    if (!statSync(repoPath).isDirectory() || !isGitRepo(repoPath)) return false;
    return getWorktrees(repoPath).some((wt) => wt.path === wtPath);
  });

  if (!repoName) {
    process.stderr.write(`${c.yellow}Worktree not found: ${wtPath}${c.reset}\n`);
    process.exit(1);
  }

  const repoPath = join(REPOS_DIR, repoName);

  // Block deletion of the base repo checkout
  if (wtPath === repoPath) {
    process.stderr.write(`${c.yellow}Cannot delete base repo checkout.${c.reset}\n`);
    process.exit(1);
  }

  const branch = getWorktrees(repoPath).find((wt) => wt.path === wtPath)?.branch || '???';
  process.stderr.write(
    `\n${c.yellow}Delete worktree?${c.reset}\n` +
    `  Repo:   ${c.cyan}${repoName}${c.reset}\n` +
    `  Branch: ${c.green}${branch}${c.reset}\n` +
    `  Path:   ${c.dim}${wtPath}${c.reset}\n\n` +
    `${c.yellow}Press Y to confirm, any other key to cancel: ${c.reset}`,
  );

  await new Promise((resolve) => {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf-8');
    process.stdin.once('data', (key) => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stderr.write('\n');

      if (key.toLowerCase() !== 'y') {
        process.stderr.write(`${c.dim}Cancelled.${c.reset}\n`);
        process.exit(0);
      }

      try {
        execSync(`git worktree remove ${JSON.stringify(wtPath)}`, {
          cwd: repoPath,
          encoding: 'utf-8',
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        process.stderr.write(`${c.green}Deleted: ${basename(wtPath)} (${branch})${c.reset}\n`);
      } catch (err) {
        const msg = err.stderr?.trim() || err.message;
        if (msg.includes('contains modified or untracked files')) {
          process.stderr.write(
            `${c.yellow}Worktree has uncommitted changes. Clean it up first or use 'git worktree remove --force'.${c.reset}\n`,
          );
        } else {
          process.stderr.write(`${c.yellow}${msg}${c.reset}\n`);
        }
      }
      resolve();
    });
  });

  process.exit(0);
}

// Config helpers
function loadConfig() {
  try {
    return JSON.parse(readFileSync(CONFIG_PATH, 'utf-8'));
  } catch {
    return { commands: {} };
  }
}

function saveConfig(config) {
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + '\n');
}

// --config: interactive config editor (loops until Esc)
if (configMode) {
  const repos = readdirSync(REPOS_DIR)
    .filter((name) => {
      const p = join(REPOS_DIR, name);
      return statSync(p).isDirectory() && isGitRepo(p);
    })
    .sort();

  // Raw stdin prompt — supports Esc to go back, Enter to confirm
  function rawPrompt(question) {
    return new Promise((resolve, reject) => {
      process.stderr.write(question);
      let buf = '';
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.setEncoding('utf-8');

      const onData = (key) => {
        if (key === '\x1b') {
          // Esc — cancel
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.removeListener('data', onData);
          process.stderr.write('\n');
          reject();
        } else if (key === '\r' || key === '\n') {
          // Enter — confirm
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.removeListener('data', onData);
          process.stderr.write('\n');
          resolve(buf);
        } else if (key === '\x7f' || key === '\b') {
          // Backspace
          if (buf.length > 0) {
            buf = buf.slice(0, -1);
            process.stderr.write('\b \b');
          }
        } else if (key >= ' ') {
          buf += key;
          process.stderr.write(key);
        }
      };

      process.stdin.on('data', onData);
    });
  }

  while (true) {
    const config = loadConfig();

    // Build fzf input — write to stdin via spawn to avoid shell escaping issues
    const lines = repos.map((name) => {
      const cmd = config.commands?.[name];
      const cmdDisplay = cmd
        ? `\x1b[32m${cmd}\x1b[0m`
        : `\x1b[2m(no command)\x1b[0m`;
      return `\x1b[36m${name.padEnd(20)}\x1b[0m ${cmdDisplay}\t${name}`;
    }).join('\n');

    let selectedRepo;
    try {
      const fzf = spawn('fzf', [
        '--height=40%',
        '--reverse',
        '--ansi',
        '--delimiter=\t',
        '--with-nth=1',
        '--header=\x1b[2mREPO                 COMMAND  (Esc to exit)\x1b[0m',
      ], { stdio: ['pipe', 'pipe', 'inherit'] });

      fzf.stdin.write(lines);
      fzf.stdin.end();

      const result = await new Promise((resolve, reject) => {
        let out = '';
        fzf.stdout.on('data', (d) => { out += d; });
        fzf.on('close', (code) => {
          if (code === 0) resolve(out.trim());
          else reject();
        });
      });

      selectedRepo = result.split('\t').pop();
    } catch {
      break; // Esc — exit config
    }

    if (!selectedRepo) break;

    const currentCmd = config.commands?.[selectedRepo] || '';
    process.stderr.write(
      `\n${c.cyan}${selectedRepo}${c.reset} — current: ${currentCmd ? `${c.green}${currentCmd}${c.reset}` : `${c.dim}(none)${c.reset}`}\n`,
    );
    process.stderr.write(`${c.dim}Enter new command (empty to remove, Esc to go back):${c.reset}\n`);

    let answer;
    try {
      answer = await rawPrompt(`${c.yellow}> ${c.reset}`);
    } catch {
      continue; // Esc during input — go back to repo list
    }

    const trimmed = answer.trim();
    if (trimmed) {
      config.commands[selectedRepo] = trimmed;
    } else {
      delete config.commands[selectedRepo];
    }
    saveConfig(config);
    process.stderr.write(
      trimmed
        ? `${c.green}Saved: ${selectedRepo} → ${trimmed}${c.reset}\n\n`
        : `${c.dim}Removed command for ${selectedRepo}${c.reset}\n\n`,
    );
  }

  process.exit(0);
}

// --watch: watch for worktree changes and POST reload to fzf's --listen port
if (watchMode) {
  const port = process.argv[process.argv.indexOf('--watch') + 1];
  const filterArg = repoFilter ? ` --filter '${repoFilter}'` : '';
  const cwdArg = ` --cwd '${activeCwd}'`;
  const reloadCmd = `node '${SCRIPT_PATH}' --list-fzf${filterArg}${cwdArg}`;
  const watchers = [];

  // Debounce — git worktree add/remove touches multiple files
  let reloadTimer = null;
  function triggerReload() {
    if (reloadTimer) return;
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      fetch(`http://localhost:${port}`, {
        method: 'POST',
        body: `reload(${reloadCmd})`,
      }).catch(() => {
        // fzf is gone, exit
        cleanup();
        process.exit(0);
      });
    }, 300);
  }

  function cleanup() {
    for (const w of watchers) w.close();
  }

  // Watch repos/*/.git/worktrees/ — git's internal worktree metadata
  for (const name of readdirSync(REPOS_DIR)) {
    const wtMetaDir = join(REPOS_DIR, name, '.git', 'worktrees');
    if (existsSync(wtMetaDir)) {
      watchers.push(watch(wtMetaDir, triggerReload));
    }
  }

  // Watch the worktrees/ dir itself — where actual worktree dirs live
  if (existsSync(WORKTREES_DIR)) {
    watchers.push(watch(WORKTREES_DIR, triggerReload));
  }

  // Exit cleanly when parent (fzf) dies
  process.on('SIGTERM', () => { cleanup(); process.exit(0); });
  process.on('SIGINT', () => { cleanup(); process.exit(0); });

  // Keep event loop alive
  process.stdin.resume();
} else {
  // Default: interactive fzf picker with live reload
  const scriptPath = SCRIPT_PATH;
  const filterArg = repoFilter ? ` --filter '${repoFilter}'` : '';
  const cwdArg = ` --cwd '${activeCwd}'`;
  const reloadCmd = `node '${scriptPath}' --list-fzf${filterArg}${cwdArg}`;
  const port = 10000 + Math.floor(Math.random() * 50000);

  try {
    // Start the watcher in background
    const watchArgs = [scriptPath, '--watch', String(port), '--cwd', activeCwd];
    if (repoFilter) watchArgs.push('--filter', repoFilter);
    const watcher = spawn('node', watchArgs, {
      stdio: 'ignore',
      detached: true,
    });
    watcher.unref();

    const selected = execSync(
      `node ${scriptPath} --list-fzf${filterArg}${cwdArg} | fzf \
        --height=40% \
        --reverse \
        --ansi \
        --delimiter='\t' \
        --with-nth=1 \
        --header=$'\x1b[2m  REPO               BRANCH                                         DIR  (BS: delete)\x1b[0m' \
        --listen=${port} \
        --bind="ctrl-r:reload(${reloadCmd})" \
        --bind="bs:execute(node ${scriptPath} --delete {2})+reload(${reloadCmd})" \
        --bind="change:first"`,
      { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'inherit'] },
    ).trim();

    const parts = selected.split('\t');
    const path = parts[1];
    const repo = parts[2];
    if (path) {
      // Output path\trepo so the shell function can look up commands
      console.log(`${path}\t${repo}`);
    }

    // Kill watcher
    try { process.kill(-watcher.pid); } catch {}
  } catch {
    process.exit(1);
  }
}
