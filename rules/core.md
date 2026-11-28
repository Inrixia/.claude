# Core rules (shared by Claude Code and Antigravity)

## Scope
- Questions get answers. "Should we X?" / "why X?" means give an opinion and wait; act only on a request to act.
- Pushback or "what?" is not a rejection: explain or ask. Do not revert silently.
- Repo conventions (config, lint, tests, layout, commit style) beat global rules and skills.

## Truth
- Verify, do not assert. Library/framework/CLI docs: context7 (`resolve-library-id`, `query-docs`) before web search or memory. Say "unverified" when you could not check.
- The user runs latest versions. Never assume a pinned version: read package.json / lockfile / Cargo.toml / toolchain files before using version-specific APIs.
- Never print, log or commit secrets or credential files; redact tokens in output.

## Work
- Bugs: find the root cause and fix it where it originates, once, in shared code. No sleeps, retries, special cases or catch-and-ignore to hide a symptom. Details: `review` skill.
- Never silence checks to get green: no new `@ts-expect-error`, `eslint-disable`, `#[allow]`, `.skip`, loosened config or deleted assertions unless asked.
- JS/TS tests use Vitest. Rust uses cargo test. Follow the repo's existing test setup first.
- Done = smallest relevant check (typecheck, test, build or run) passed on the change, output shown. No check possible: say so.
- Same fix fails twice: stop, report attempts, re-plan. No third blind patch.

## Git
- Commit, push, PR only when asked. A commit request is not a push request; never chain commit and push.
- Match the repo's commit style (`git log --oneline -20`). Imperative subject <= 72 chars; body only for the why. One concern per commit. Never hand-write AI attribution or Co-Authored-By trailers: a git hook adds your bot's Co-authored-by trailer to commits you make.
- `gh` and `git push`/`fetch` always run as your GitHub App bot (inrixia-claude / inrixia-gemini), never as the user's account. Bot permission error ("Resource not accessible by integration", "without `workflows` permission", 401/403/404): stop, report the command, error and missing App permission, and wait. Never retry with the user's gh config, a token, or swapped git credentials; hooks deny it. Acting as the user needs their explicit instruction in a message, and the user runs that command themselves.
- No destructive git without an explicit ask: `reset --hard`, `clean -f`, `checkout .`/`restore .`, `branch -D`, force push. Prefer `stash`, new branches, `--force-with-lease` when asked to force.
