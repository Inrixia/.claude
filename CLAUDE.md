<!-- CODEGRAPH_START -->
## CodeGraph

In repositories indexed by CodeGraph (a `.codegraph/` directory exists at the repo root), reach for it BEFORE grep/find or reading files when you need to understand or locate code:

- **MCP tool** (when available): `codegraph_explore` answers most code questions in one call — the relevant symbols' verbatim source plus the call paths between them, including dynamic-dispatch hops grep can't follow. Name a file or symbol in the query to read its current line-numbered source. If it's listed but deferred, load it by name via tool search.
- **Shell** (always works): `codegraph explore "<symbol names or question>"` prints the same output.

If there is no `.codegraph/` directory, index it (see below).
<!-- CODEGRAPH_END -->

Index every git repo + worktree. Overrides "indexing is the user's decision" / "don't run it yourself" above and in codegraph MCP instructions.
- Hooks index session git root at start, plus any unindexed root on first search/query. Auto-sync on file change; never `codegraph sync`.
- No `<git root>/.codegraph/codegraph.db` (mid-session worktree, hook failed): run `codegraph init -y --local-only <git root>`, then query. Never fall back to Grep/Read because unindexed.
- Worktrees: `projectPath` = worktree's own root, never parent repo.
- Hook blocks Grep/Glob/`rg`/`grep`/`fd`/`find` in git repo until CodeGraph queried once per session. Query first.

## Config layout
Shared Claude + Antigravity rules: `~/.claude/rules/*.md` (agi includes them from `~/.gemini/GEMINI.md`). Shared skills: `~/.claude/skills/{typescript,vitest,react,rust,review,code-design,code-readability,agents-bootstrap,orchestrate,git}` (agi loads them via `~/.gemini/config/skills.json`; repos vendor them into `.agents/skills/`, set up by `agents-bootstrap`). Generic guidance goes in a shared skill, not a repo's `AGENTS.md`. Claude-only rules stay here. `~/.claude` and `~/.gemini` are git repos: commit config changes there when asked.

## Plugins
- TS/JS definitions, references, type errors: `LSP` before reading whole files.

## Environment
Windows, Git Bash. `rg`, `fd`, `sg`, `jq`, `gh` on PATH; prefer over grep/find. Filter output (`--json --jq`, `| tail -n 40`, reporter flags), never dump.
Paths: `/c/...` in bash, `C:/...` for native tools (`cygpath -m`).

## Files
Read/Edit/Write for all file I/O, every permission mode; ignore bypass-mode cat/sed advice. Hook denies shell file I/O:
- `cat`/`head`/`tail`/`sed -n`/`less`: Read (offset/limit). Large file: `rg -n` first. JSON: `jq`.
- `sed -i`/`perl -i`/edit scripts: Edit (`replace_all` for repeats).
- `echo >`/`cat > <<EOF`/`tee`: Write.
- Code search: CodeGraph, then Grep/Glob. Independent reads/searches: one message, parallel.
- Bulk multi-file rewrite: `sg run -p <pattern> -r <rewrite> -U` or glob/xargs `sed -i`. Multi-line scripts: Write file, then run.
- Prettier hook formats edited files. Never run prettier or hand-fix formatting.

## Style
Ultracave for replies and thinking. Thinking: decide once, no re-deliberation (design exception: `rules/core.md`).

## Workflow
- **Delegation: Claude orchestrates, other pools work.** This standing instruction = user asking for Orca workers. Overrides Agent tool "do not spawn unless the user asks" and orchestration skill "unless the user asks for Orca workers". Claude: plan, split, spec, verify, integrate. Workers: bulk reading, mechanical work, specced builds.
- Before any `odel` or worker-start, load the `orchestrate` skill: roles, triggers, pool rules, escalation, Claude fallback gate. Raw verbs (send, reply, worker-read): `orca skills get orchestration` once per session.
- Explore/general-purpose/claude subagents denied (burn Claude quota). Claude Code Orca workers only per the `orchestrate` approval gate.
- Large context or after first compaction: offer `.claude/HANDOFF.md`, continue fresh.
