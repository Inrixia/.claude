---
name: git
description: House git and GitHub practice - commit series structure for review, message format, integrating cherry-picked or worker commits, rebase over merge, PR titles and bodies, attribution, history safety. Use when committing, splitting or rewording commits, cherry-picking, rebasing or merging branches, opening a PR, or pushing.
---

# Git

How history is shaped so a reviewer can read it one commit at a time. The repo's commit log, `CONTRIBUTING` and PR template win on conflict. Portable: no assumptions about the agent, identity or hooks in use.

## Commit series

- One concern per commit. Keep kinds apart: dependency and toolchain bumps, compile fixes, mechanical renames, behavior changes, bug fixes, test-only updates, docs, nits.
- Renames and moves get their own commit with no behavior change, so a reviewer skims them. A behavior change never rides inside a rename.
- Each bug fix is its own commit, with its regression test in the same commit; the subject names the bug.
- A larger change (feature, redesign) stays separate from the renames and fixes it builds on. Order the series so preparation lands first.
- Each commit typechecks and passes its tests where practical.
- Review fixes land as new commits, one per finding, not amends to reviewed commits, so re-review reads only the fix diff.
- No incidental churn: check `git diff --stat` before committing; a file showing whole-file changes for a small edit is line-ending or formatting churn (`git diff --ignore-cr-at-eol`). Restore the original endings.

## Messages

- Read `git log --oneline -20` first and match it: scope prefix (`MemoryStore: ...`) if the repo uses one, conventional prefixes (`feat:`) only if it does.
- Subject: imperative, at most 72 characters, names the behavior changed: `MemoryStore: build guarded stream before mutating fill state`, never `update MemoryStore` or `fix bug`.
- Body only for the why: a constraint, a tradeoff, a rejected alternative. No file lists; the diff shows them.
- Plain ASCII punctuation, no em dashes or smart quotes. No numbers unless a code constraint or a sourced measurement.
- AI attribution follows the repo's policy (`CONTRIBUTING`, PR template). With no policy, add no "Generated with" lines or AI `Co-Authored-By` trailers by hand; a trailer your environment adds automatically stays, never duplicated.

## Integrating others' work

- Worker or cherry-picked commits are reworded to the repo style on integration, keeping one commit per concern: `git cherry-pick <sha> && git commit --amend -m "<subject>"`. Amend keeps the original author. Chain with `&&`: after a conflicted pick, a bare amend rewrites the previous commit instead. Only on local, unpushed commits.
- Linear work fast-forwards (`git merge --ff-only`). A branch that diverged from its target (own commits ahead, target moved on) rebases onto the target (`git rebase <target>`) instead of merging it in; no merge commits unless the repo uses them.
- Rebasing or amending a pushed branch needs a force push: only with the branch owner's agreement, and only `--force-with-lease`.
- Before reporting, list the series (`git log --oneline <base>..HEAD`) and read each subject as the reviewer will.

## Safety

- No destructive commands without an explicit ask: `reset --hard`, `clean -f`, `checkout .`/`restore .`, `branch -D`, force push.
- Stash only with `git stash push -u -m "<tag>"`, then `git stash apply <sha>`; never bare `stash`/`pop`, the stack is shared across worktrees and sessions.

## Pull requests

- Title in commit-subject style. Body: what changed and why in a few lines, then how it was checked. No file lists, no AI attribution.
- Keep the reviewed commit series rather than squashing it, unless the repo squash-merges.
