---
name: agents-bootstrap
description: Bootstrap or audit a repo's agent setup - minimal AGENTS.md, shared skills from Inrixia/.claude vendored into .agents/skills by the daily update-skills workflow, documented test/build/typecheck commands - without touching source or test code. Use when asked to "add AGENTS.md", "set up agents/skills", "bootstrap agent config", "do the TidaLuna AGENTS setup here", or to check a repo's agents/skills/tests references are defined and current.
---

# Agents bootstrap

Gives a repo one minimal entry point (`AGENTS.md`) plus shared skills vendored from [Inrixia/.claude](https://github.com/Inrixia/.claude). Generic guidance (code design, smells, language rules, review, tests) lives in those skills; `AGENTS.md` holds only the Skills block and facts specific to this repo. Works on new and existing repos. Rerunning on a bootstrapped repo is an audit: fix drift, leave what is already correct.

## Boundaries

- Never edit source, tests, or build/lint/test config. Only touch: `AGENTS.md`, `CLAUDE.md` (merge then remove), `.agents/**`, `.github/workflows/update-skills.yml`, `package.json` (`agentSkills` only, and removing an old `updateSkills` script), and ignore/publish files when needed to keep the new files out.
- Facts in `AGENTS.md` come from files and commands you ran. Unknown: leave it out.
- Guidance that applies to any repo belongs in a shared skill, not `AGENTS.md`. Missing from the skills: propose a PR to Inrixia/.claude instead of writing it locally.
- Missing tests, typecheck or CI: report the gap; do not add them.
- Commit, push and PR only when asked. Repo commit style.

## Steps

1. **Survey (read only).** Lockfile (package manager), `package.json` scripts/deps/`files`, `tsconfig*`, `Cargo.toml`, formatter and linter config, test runner config, `.github/workflows/*`, publish rules, README, existing `AGENTS.md`/`CLAUDE.md`/`.claude/`/`.agents/`/`.agents/update-skills.mjs`/`scripts/update-skills.mjs`. Skim a few source files for conventions that differ from the skills.
2. **Run the checks** the repo has (install, typecheck, test, build). Record what passes and what already fails.
3. **Pick skills.** Available: `gh api repos/Inrixia/.claude/contents/skills --jq '.[].name'` (skip `agents-bootstrap`). Always `code-design`, `code-readability`, `review` and `git`. `typescript` if `.ts`; `react` if react is a dep; `vitest` if vitest is a dep; `rust` if `Cargo.toml`.
4. **Install the updater.** Copy `assets/update-skills.workflow.yml` (beside this file) to `.github/workflows/update-skills.yml` unchanged.
   - Node repo: `package.json` gets `"agentSkills": { "source": "Inrixia/.claude", "ref": "main", "skills": [...] }`.
   - No `package.json`: write the same object to `.agents/skills.json`.
   - Older setups: delete `.agents/update-skills.mjs` or `scripts/update-skills.mjs` and the `updateSkills` `package.json` script.
   - First vendoring locally, from the repo root: `node <this skill dir>/../../.github/scripts/vendor-skills.mjs sync <this skill dir>/../..` (the local Inrixia/.claude checkout); run it twice, the second run must leave `git status` unchanged.
5. **Write `AGENTS.md`** from `assets/AGENTS.template.md`. Fill every placeholder, delete every `<!-- -->` comment, drop empty sections. Each line must be something an agent would get wrong with only the skills loaded.
   - Existing `AGENTS.md`: replace any old shared-guidance section with the Skills block, delete content a vendored skill already covers (code design, smells, naming, generic test rules), keep repo-specific facts. Repo conventions that override a skill (barrels vs "no new barrel files") stay under Repo rules.
6. **`CLAUDE.md`.** Claude Code reads `AGENTS.md` only when no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` exists ([docs](https://code.claude.com/docs/en/memory)), and never loads `.agents/skills` as skills; the Skills block covers that. Merge unique `CLAUDE.md` content into `AGENTS.md`, then `git rm` it. Repo-owned skills in `.claude/skills/<name>`: `git mv` to `.agents/skills/<name>` (no `.vendored` marker, so the updater leaves them alone), update every path naming them, add a Skills line.
7. **Keep new files out of builds and packages.** Check test include globs, `tsconfig` include, lint/format ignores and publish rules (`files`, `.npmignore`, Cargo `include`/`exclude`). Touch them only when `.agents/` or `AGENTS.md` would leak or get scanned.
8. **Verify.** Repo checks from step 2 give the same result. Second vendor sync run leaves `git status` unchanged. Formatter check on `AGENTS.md` if the repo has a formatter.

## Report

Skills vendored, files added/moved/removed, check output, gaps found (no tests, broken scripts, no CI), guidance that should move into a shared skill, anything skipped. Remind the user to enable "Allow GitHub Actions to create and approve pull requests" on the repo (`gh api -X PUT repos/<owner>/<repo>/actions/permissions/workflow -F can_approve_pull_request_reviews=true -f default_workflow_permissions=<current value>`, current value from a `gh api` GET on the same path), since the bot cannot.
