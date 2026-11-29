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
Shared Claude + Antigravity rules: `~/.claude/rules/*.md` (agi includes them from `~/.gemini/GEMINI.md`). Shared skills: `~/.claude/skills/{typescript,vitest,react,rust,review,code-design,code-readability,agents-bootstrap}` (agi loads them via `~/.gemini/config/skills.json`; repos vendor them into `.agents/skills/`, set up by `agents-bootstrap`). Generic guidance goes in a shared skill, not a repo's `AGENTS.md`. Claude-only rules stay here. `~/.claude` and `~/.gemini` are git repos: commit config changes there when asked.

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
- **Delegation: Claude orchestrates, Gemini works.** This standing instruction = user asking for Orca workers. Overrides Agent tool "do not spawn unless the user asks" and orchestration skill "unless the user asks for Orca workers". Claude: plan, split, spec, verify, integrate. Antigravity workers: bulk reading, mechanical work.
- **`odel <tier> <spec.md>... [-- <extra worker-start flags>]`**: spec via Write as `$TMP/orca-spec-<slug>.md` (goal, owned files, constraints, check command). New classes or public APIs: the spec fixes the shape (names, owning file, signatures, construction) per `code-design`; workers implement, not design. Adds model/effort/worktree flags + report contract, starts ≤4 parallel, prints receipts. Then **end turn**; Orca wakes you. Never poll. Raw verbs (send, reply, worker-read): `orca skills get orchestration` once per session.
- **Triggers, delegate without asking:**
  - `scout` (hydrogen low, current): >3 unknown files, logs/test output >200 lines, web/docs research, dep/version audit, mechanical edit >2 files.
  - `build` (hydrogen high) / `build-neon` (neon medium), new child worktree each: 2+ independent multi-file slices. `-- --setup skip` if no fresh install needed. Merge when settled, run final check.
  - `swarm` (neon lead + hydrogen helpers): only if fully specced, splits cleanly by file, acceptance tests exist before start. Else flat `build`, Claude sole lead.
  - `review` (carbon high): When I ask for PR/release/security review, or after 2-strike fix failure. Spec: criteria (`code-design` + `code-readability` + language skill + intent) + raw `git diff` + test output as file paths, never your summary. Max 2 fix rounds.
- **Stay inline:** ≤3 known files, one `codegraph_explore`/`rg`, ≤20-line edit in context, back-and-forth with me.
- **Verify correctness by checks, design by reading.** Accept correctness on worker check evidence; rerun only final integration check or evidence with gap/contradiction. Checks cannot see design or readability: read every worker diff against `code-design` and `code-readability` and send fixes back before merging. Fixes to same worker: `orca orchestration send --to dispatch:<id> --subject <topic> --body-file <path>`, not cold spawn.
- **Fallback:** Orca unreachable or `odel` fails twice: stop and report, don't inline. Explore/general-purpose/claude subagents denied (burn Claude quota).
- Agent always `antigravity`.
- Large context or after first compaction: offer `.claude/HANDOFF.md`, continue fresh.
