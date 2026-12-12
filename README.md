# ~/.claude

Personal Claude Code configuration. The `.gitignore` is an allowlist: only the files below are tracked; sessions, transcripts, credentials, caches, plugins and vendored skills stay local.

| Path | Purpose |
|------|---------|
| `CLAUDE.md` | Claude-only global instructions (tooling, delegation, environment). |
| `rules/core.md` | Shared core rules: scope, verification, root-cause fixing, git. Always loaded. |
| `skills/typescript` | TypeScript house rules, type design, errors/async, modules and packaging, runtime validation, tsconfig. |
| `skills/vitest` | Vitest (default JS/TS test runner): writing tests, mocking, config, Jest migration. |
| `skills/react` | React components, hooks, effects, compiler-aware performance, forms, RSC, testing. |
| `skills/rust` | Idiomatic Rust, errors, async, Cargo/lints, testing, unsafe/FFI. |
| `skills/review` | Code review, verifying findings, debugging and fixing at the root cause. |
| `skills/code-design` | Language-agnostic code design and smells: reuse, ownership, construction, errors, layout. |
| `skills/code-readability` | Language-agnostic readability: naming, explaining consts, line shape, blank-line paragraphs, flow, comments. |
| `skills/git` | Commit series structure for review, message format, integrating worker commits, rebase over merge, PRs, attribution, history safety. Portable for vendoring. |
| `skills/agents-bootstrap` | Sets up or audits a repo's `AGENTS.md`, vendored skills and `update-skills` caller workflow. |
| `hooks/` | PreToolUse/PostToolUse hooks. Run `npm test` after `npm i` in a worktree or clone (the live config dir never needs it). |
| `git-hooks/agent-trailers.sh` | Global git config hook: adds the agent's bot trailer to commits made from an agent shell (`CLAUDECODE`/`ANTIGRAVITY_AGENT`). |
| `git-hooks/credential.sh` | Global git credential helper: authenticates agent HTTPS `github.com` pushes/fetches as the bot; passes humans and other hosts through to GCM. |
| `hooks/agent-gh-token.mjs` | Keeps a GitHub App installation token in the agent's `GH_CONFIG_DIR` so `gh` and `git` act as the bot. |
| `hooks/setup-gh-apps.mjs` | Syncs the bot GitHub Apps' metadata and installation IDs into `config.json`. Secrets live in `~/.config/gh-agent-bots`. |
| `agents/` | Subagent definitions. |
| `settings.json`, `keybindings.json` | Claude Code settings (permissions, hooks, skill overrides). |

Bot attribution setup (git config hooks, tested on 2.56; they run before any repo hook, husky included):

```sh
git config --global hook.agent-trailers.command 'sh "$HOME/.claude/git-hooks/agent-trailers.sh"'
git config --global --add hook.agent-trailers.event prepare-commit-msg
git config --global credential.helper ''
git config --global --add credential.helper '!sh "$HOME/.claude/git-hooks/credential.sh"'
```

### Create the Apps

1. Create two private GitHub Apps manually (e.g. `Inrixia Claude`, `Inrixia Gemini`), with webhooks inactive.
2. Permissions: `contents` write, `pull_requests` write, `issues` write, `workflows` write, `actions` write, `metadata` read, `checks` read, `statuses` read. `workflows` is required: without it GitHub refuses the bot's pushes and merges that touch `.github/workflows`. `actions` write lets the bot re-run failed jobs (`gh run rerun`) and dispatch workflows. After changing permissions, accept the request on each installation (github.com/settings/installations). `setup-gh-apps.mjs` fails when an installation lacks one.
3. Generate a private key for each App and save it as `~/.config/gh-agent-bots/<agent>.pem` (`claude.pem`, `gemini.pem`), save `{"bots":{"claude":{"appId":...},"gemini":{"appId":...}}}` to `~/.config/gh-agent-bots/config.json`, install both Apps on your repos, then run `node ~/.claude/hooks/setup-gh-apps.mjs`.

## Hooks

- `agent-gh-token.mjs`: refreshes the agent's GitHub App token in `GH_CONFIG_DIR`, asks before `gh pr merge`, and denies gh with any auth other than the bot's (the user's gh config, `GH_TOKEN`/`GITHUB_TOKEN`). Agents never fall back to the user's account; `git-hooks/credential.sh` has no user fallback for agents and `git-guardrails.mjs` denies `git -c credential.*`.
- `bash-file-io.mjs`: denies shell file reads/edits (`cat`, `sed -i`, `echo >`, inline scripts) in favor of Read/Edit/Write.
- `codegraph-first.mjs`: requires one CodeGraph query per session before grep/find in indexed repos.
- `git-guardrails.mjs`: asks for confirmation before `reset --hard`, `clean -f`, `checkout .`/`restore .`, `switch --discard-changes`, `branch -D` and force push (`--force-with-lease` allowed).
- `prettier-format.mjs`: formats edited files.
- `skills-first.mjs`: denies a code edit in a git repo until the agent has loaded `code-design`, `code-readability` and the file's language skills (`typescript`, `react`, `rust`, `vitest` for tests). Loads count via the Skill tool or a `SKILL.md` read; subagents load their own; skills installed nowhere are not required.

## Shared with Antigravity

`~/.gemini` (a separate repo) reuses this config so Claude and Antigravity workers follow the same rules:

- `~/.gemini/GEMINI.md` includes `rules/core.md`.
- `~/.gemini/config/skills.json` loads the skills above from `skills/`.
- The `claude-parity` plugin's PreToolUse hook imports `hooks/git-guardrails.mjs`, `hooks/agent-gh-token.mjs` and `hooks/skills-first.mjs`.

Repos vendor skills from this repo into `.agents/skills/` via `.github/scripts/vendor-skills.mjs` and the reusable `.github/workflows/update-skills.yml` workflow (list in `package.json` `agentSkills` or `.agents/skills.json`); `skills/agents-bootstrap` installs the caller workflow. Generic guidance goes in a skill here, not in each repo's `AGENTS.md`.

Edit shared rules and skills here only.
