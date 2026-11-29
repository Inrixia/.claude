---
name: orchestrate
description: Pick and start Orca workers across providers at the lowest subscription cost - live pool health, tiered role presets (scout, build, plan-build, review, review-deep, lead), cross-pool rule, bounded reviews, escalation without duplicated context, Claude fallback gate. Use before any `odel` or `orca orchestration worker-start`, when delegating, fanning out or reviewing via workers, when a worker reports quota exhaustion, or when you are a lead worker starting helpers.
---

# Orchestrate

Goal: every task done by the cheapest model at the cheapest effort that does it right the first time. Cost is subscription quota, not token price. A redo costs more than a slightly stronger first pick, so pick for "right first time", then cheapest.

`odel` (`scripts/odel.mjs`) starts workers from `scripts/presets.json`, the single owner of pools, the tiered model list (cheapest first per pool), roles, rules and the report contract. Each role names a minimum tier and effort; `odel` picks the lowest eligible tier, then the pool with the most quota left, ranking your own pool and any `--avoid` pool last. Model judgement lives in [references/models.md](references/models.md): read it when choosing outside a preset.

## Pools

A pool is one quota bucket set. Group by pool, not brand:

- `claude-code`: Claude Code subscription (this session, when you are Claude).
- `agy-gemini`: Antigravity Gemini models, including Orchestrator models.
- `agy-3p`: Antigravity-served Claude and GPT models. Separate small buckets; a Claude coordinator using them is cross-pool and fine.
- `codex` and any future agent: their own pool via Orca rate limits.

Rules:

- Avoid your own pool. `odel` ranks it last automatically (`--self <pool>`, else `claude-code` under Claude Code, `agy-gemini` under Antigravity; an agy Claude or GPT model passes `--self agy-3p`).
- Same-pool dispatch for non-Claude coordinators (a Gemini lead starting Hydrogen helpers) is allowed without asking, as the last choice.
- `claude-code` workers (`--agent claude --model <id>`) only when no agy model can run the role or the user explicitly asked for Claude workers, AND the user agreed. Ask once, naming the task and why agy cannot run it; on yes run `odel approve claude-code`. `odel` refuses `claude-code` starts without an approval from the last 30 minutes, so a later spawn needs a new ask. Never record an approval the user did not give, and never bypass `odel` with raw `worker-start --agent claude`.
- Spread load: `odel` already prefers the healthier pool within a tier; override only with a reason.

## Before dispatch

Run `odel status` once per batch. It shows each pool's health (Orca rate limits; agy quota from the statusLine cache with its age; exhaustion marks; approvals), its models with tiers, and what each role would pick. A stale or missing agy reading is not a blocker: dispatch and react to exhaustion.

Never run `agy` headlessly (`agy -p`, including slash commands or model probes): Google flags accounts for it. Orca workers (ACP) are the only sanctioned path.

## Choosing a role

Decide from task shape, cheapest first:

| Task shape | Role | Notes |
|---|---|---|
| Read, search, summarise, research, logs, mechanical edit with exact spec | `scout` | Current worktree. Default for anything read-only. Triggers: more than 3 unknown files, logs or test output over 200 lines, web/docs research, dependency audit, mechanical edit over 2 files. |
| Implement a slice with fixed shapes and a check command | `build` | New child worktree per slice. `-- --setup skip` when no fresh install is needed. Merge when settled, run the final check yourself. |
| Multi-step change needing its own plan, several files, unclear order, or one that failed a `build` | `plan-build` | Orchestrator model plans with a strong model and executes with cheap ones in one worker. Use instead of fanning out yourself when slices are not independent. |
| Bugs, regressions in a diff | `review` | High tier, medium effort, read-only. See Reviews. |
| Security, release, or a deep review the user asked for | `review-deep` | Top tier, high effort. Only these cases. |
| Large job splitting into independent file-disjoint parts with acceptance tests ready | `lead` | Lead starts helpers via `odel`; mixed pools allowed. Otherwise use `plan-build` or flat `build`s with you as lead. |

Shortcuts: `odel scout <spec>` and `odel build <spec>` cover most work with no model choice. Override only with a reason from models.md: `--effort <level>` alone adjusts the picked model; `--model <id> --effort <level>` picks explicitly (skips pool ranking). Always pass `--effort` with `--model` where the model has effort levels; Orca otherwise uses the model default, often high.

Stay inline (no worker) for: at most 3 known files, one search, a small edit already in context, or back-and-forth with the user.

## Specs

Spec file via Write as `$TMP/orca-spec-<slug>.md`: goal, owned files, constraints, check command. New classes or public APIs: the spec fixes the shape (names, owning file, signatures, construction) per `code-design`; workers implement, not design. Point at files and skills by path instead of pasting their content. `odel` appends the role rules and report contract.

After dispatch, end the turn. Orca wakes you on `worker_done`. Never poll.

## Reviews

Reviews are the easiest way to burn quota: a top-tier model at high effort reading a whole repo. Keep them bounded:

- When: the user asks for a PR, release or security review, or after a two-strike fix failure. Not for every worker diff: you already read each diff for design, and checks cover correctness.
- One review per change set, on the merged diff, never one per worker.
- Default `review` (high tier, medium effort). `review-deep` only for security, release, or when the user asks for depth. Low-risk changes (docs, config, mechanical renames) get no worker review.
- Avoid the author's pool: `odel review --avoid <author pool> <spec>`.
- Spec: raw `git diff` and test output written to files and passed as paths, plus the criteria (`code-design`, `code-readability`, language skill) and a few lines of intent. Never your summary, never "review the repo". The role rules keep the reviewer on the diff, forbid re-running the suite and cap findings.
- Re-review after fixes: `send` only the fix diff to the same reviewer, which keeps its context. Never start a fresh reviewer on the full diff. At most 2 fix rounds.

Orca has no runtime cap for workers (`--timeout-ms` bounds the start only), so scope is the only limit: a narrow spec is the timeout.

## Verify and escalate

Correctness by checks, design by reading. Accept a worker's check evidence; rerun only the final integration check or evidence with a gap. Read every diff against `code-design`, `code-readability` and the language skill.

Escalate without re-sending context:

1. Fix: `orca orchestration send --to dispatch:<id> --subject <topic> --body-file <path>` to the same worker. It keeps its context; no new model reads the repo again.
2. Same worker failed twice: one new worker in the failed worker's worktree (`odel plan-build --worktree name:<worktree> <spec>`), usually `plan-build` or one step up in models.md. Its spec is the original spec plus the failed worker's report file, not a transcript.
3. Still failing: stop and report attempts to the user. No third blind attempt.

## Quota exhaustion

A worker report or error matching `individual quota reached`, `exhausted your quota`, `RESOURCE_EXHAUSTED`, `exceeded your current quota` or `usage limit reached`: mark the pool and re-dispatch; `odel` then picks from other pools.

```
odel exhausted agy-gemini [--until <ISO reset time>]
odel exhausted agy-gemini --clear
```

Pass `--until` when the error names a reset time; without it the mark lasts 5 hours.

Orca unreachable or `odel` failing twice: stop and report; do not do the work inline.
