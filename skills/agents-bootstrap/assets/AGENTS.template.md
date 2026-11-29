# AGENTS.md

<!-- One or two lines: what the repo is, language/tooling, package manager. -->

## Skills

`.agents/skills/` holds shared skills vendored from [Inrixia/.claude](https://github.com/Inrixia/.claude) by `<UPDATE_COMMAND>` (list: `agentSkills` in `<CONFIG_FILE>`). Don't edit them here: change a skill by PR to Inrixia/.claude, then rerun. Before editing code, read `code-design`, `code-readability` and every matching `SKILL.md` below and apply them; before reporting done, re-read your diff against them. This file wins on conflict.

<!-- One line per vendored or repo-owned skill; drop lines for skills not vendored. -->

- Writing or refactoring any code: `code-design`, `code-readability`
- Editing `.ts`/`.tsx`: `typescript`
- React components/hooks: `react`
- Editing `.rs`/`Cargo.toml`: `rust`
- Writing or fixing tests: `vitest`
- Reviewing, debugging or fixing a bug: `review`

## Commands

<!-- Only commands that exist and ran during bootstrap. Note broken ones and pre-existing failures. -->

- `<install>`: install.
- `<typecheck>`: typecheck.
- `<test>`: tests. CI: <what runs, or "none">.
- `<build>`: build.

## Repo rules

<!-- Only what an agent would get wrong from the skills alone: layout, barrels, import style, where tests go, formatter settings, conventions that override a skill. Omit if none. -->

## Gotchas

<!-- Release/publish triggers, platform differences, security checks to keep. Omit if none. -->
