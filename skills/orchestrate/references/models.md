# Models

`scripts/presets.json` owns the model list, tiers and role presets; `odel status` prints them with live pool health. This file is judgement only: when to step outside a preset and how to choose. Relative costs come from published per-token prices and are unverified: order only.

## Tiers

| Tier | Good for | Not for |
|---|---|---|
| cheap | Search, summarise, extract, logs, mechanical edits with an exact spec | Judgement calls, unfamiliar code |
| mid | Specced implementation, tests, routine fixes, default diff review prep | Open design, subtle concurrency or security |
| high | Design-sensitive code, unfamiliar codebases, leads, default reviews | Bulk reading (wasteful) |
| top | Security and release reviews, hard debugging after a lower tier failed | Anything a lower tier has not tried, unless security |
| orchestrator | `plan-build`: one worker that plans with the named model and executes with Hydrogen | Pure reads, single-file edits |

Within a pool the list is cheapest first. Across pools, `odel` prefers the pool with more quota left, so `agy-3p` absorbs load when `agy-gemini` runs low.

## Effort

Quota drains in proportion to token cost, and higher effort means more thinking tokens, so effort is the cheapest lever.

- Raise effort before tier when a worker misses details; raise tier when it misreads intent or design.
- `--effort` without `--model` adjusts the picked model; with `--model` always pass it where the model has levels, or Orca uses the model default, often high.
- `gpt-oss-120b-medium` has its effort fixed in the id. Orchestrator models take no `--effort` (semantics unverified).

## Pool notes

- `agy-gemini`: the main pool. Orchestrator models count here (planner plus executor tokens): cheaper than a Neon worker doing all the typing, dearer than a Hydrogen `build` with a good spec. The executor is not configurable per dispatch (Orca cannot pass agy `--settings`).
- `agy-3p`: separate small buckets for agy-served Claude and GPT. Use to spread load and as a cross-pool reviewer for Gemini-authored code (`--avoid agy-gemini`). A Claude coordinator using it is cross-pool.
- `claude-code`: fallback only, behind `odel approve claude-code` after the user agrees. Even Haiku drains the Claude subscription faster than the cheapest agy models; use `--agent claude --model claude-haiku-5-5` or `claude-sonnet-5-5` at low or medium effort.
- Other agents (`orca agent installed --json`): add a pool to `presets.json` (its Orca `rateLimits` key) and models only after one trial task.

## Verifying an id

`odel scout --model <id> --effort low <spec>` with a spec that only asks the worker to report its model. Orca rejects an unknown id before any model turn (`Unknown model ID`), so a typo costs nothing. Never probe with `agy` directly.
