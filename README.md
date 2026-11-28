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
| `skills/code-design` | Language-agnostic code design and smells: reuse, ownership, construction, errors, layout, naming. |
| `skills/agents-bootstrap` | Sets up or audits a repo's `AGENTS.md` and vendored skills (`.agents/update-skills.mjs`). |
| `hooks/` | PreToolUse/PostToolUse hooks. Each `*.test.mjs` runs with `node <file>`. |
| `agents/` | Subagent definitions. |
| `settings.json`, `keybindings.json` | Claude Code settings (permissions, hooks, skill overrides). |

## Hooks

- `bash-file-io.mjs`: denies shell file reads/edits (`cat`, `sed -i`, `echo >`, inline scripts) in favor of Read/Edit/Write.
- `codegraph-first.mjs`: requires one CodeGraph query per session before grep/find in indexed repos.
- `git-guardrails.mjs`: asks for confirmation before `reset --hard`, `clean -f`, `checkout .`/`restore .`, `switch --discard-changes`, `branch -D` and force push (`--force-with-lease` allowed).
- `prettier-format.mjs`: formats edited files.

## Shared with Antigravity

`~/.gemini` (a separate repo) reuses this config so Claude and Antigravity workers follow the same rules:

- `~/.gemini/GEMINI.md` includes `rules/core.md`.
- `~/.gemini/config/skills.json` loads the skills above from `skills/`.

Repos vendor skills from this repo into `.agents/skills/` with `.agents/update-skills.mjs` (list in `package.json` `agentSkills`); `skills/agents-bootstrap` sets that up. Generic guidance goes in a skill here, not in each repo's `AGENTS.md`.
- The `claude-parity` plugin's PreToolUse hook imports `hooks/git-guardrails.mjs`.

Edit shared rules and skills here only.
