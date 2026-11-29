import { describe, expect, test } from "vitest";
import { DEFAULT_EXHAUSTED_MS, MAX_USED_PERCENT, isEligible, pickCandidate, poolHealth, poolOf, skipReason } from "./pick.mjs";
import presets from "./presets.json" with { type: "json" };

const { pools, tiers } = presets;
const now = new Date("2026-01-01T00:00:00Z");
const FUTURE = "2099-01-01T00:00:00Z";
const PAST = "2000-01-01T00:00:00Z";
const poolById = (id) => pools.find((p) => p.id === id);
const health = (id, ctx) => poolHealth(poolById(id), { rateLimits: {}, exhausted: {}, now, ...ctx });
const okLimit = (sessionUsed, weeklyUsed) => ({
	status: "ok",
	session: { usedPercent: sessionUsed },
	weekly: { usedPercent: weeklyUsed },
});
const quota = (buckets, at = "2025-12-31T22:00:00Z") => ({ at, buckets });

describe("poolOf", () => {
	test.for([
		[{ agent: "antigravity", model: "gemini-4-neon" }, "agy-gemini"],
		[{ agent: "antigravity", model: "Orchestrator (Neon)" }, "agy-gemini"],
		[{ agent: "antigravity", model: "claude-sonnet-5-5" }, "agy-3p"],
		[{ agent: "antigravity", model: "gpt-oss-120b-medium" }, "agy-3p"],
		[{ agent: "claude", model: "opus" }, "claude-code"],
	])("routes %j to its quota pool", ([candidate, id]) => {
		expect(poolOf(pools, candidate)).toBe(id);
	});

	test("agent with no pool falls back to the agent id", () => {
		expect(poolOf(pools, { agent: "opencode", model: "x" })).toBe("opencode");
	});
});

describe("poolHealth", () => {
	test("mark with a future until blocks, a past until no longer does", () => {
		const rateLimits = { claude: okLimit(0, 0) };

		expect(health("claude-code", { rateLimits, exhausted: { "claude-code": FUTURE } })).toEqual({
			usable: false,
			summary: `exhausted until ${FUTURE}`,
		});
		expect(health("claude-code", { rateLimits, exhausted: { "claude-code": PAST } }).usable).toBe(true);
	});

	test("rate limit status not ok is unusable and reports its error", () => {
		const rateLimits = { codex: { status: "unavailable", error: "Codex not signed in" } };

		expect(health("codex", { rateLimits })).toEqual({ usable: false, summary: "Codex not signed in" });
	});

	test("usedPercent at the threshold is unusable, just below is usable", () => {
		const at = health("claude-code", { rateLimits: { claude: okLimit(MAX_USED_PERCENT, 10) } });
		const below = health("claude-code", { rateLimits: { claude: okLimit(MAX_USED_PERCENT - 1, 52) } });

		expect(at.usable).toBe(false);
		expect(below).toMatchObject({ usable: true, summary: "session 89% weekly 52% used" });
	});

	test("weekly usage over the threshold blocks even when the session is fresh", () => {
		expect(health("claude-code", { rateLimits: { claude: okLimit(0, 95) } }).usable).toBe(false);
	});

	test("remaining for a rateLimit pool is what the busier window leaves", () => {
		expect(health("claude-code", { rateLimits: { claude: okLimit(24, 52) } }).remaining).toBeCloseTo(0.48);
	});

	test("agy bucket below the floor makes the pool unusable and remaining is the tightest bucket", () => {
		const agyQuota = quota({
			"gemini-weekly": { remaining_fraction: 0.05, reset_time: FUTURE },
			"gemini-5h": { remaining_fraction: 0.87, reset_time: FUTURE },
		});

		expect(health("agy-gemini", { agyQuota })).toEqual({
			usable: false,
			summary: "gemini-weekly 5% gemini-5h 87% left (statusLine 2h ago)",
			remaining: 0.05,
		});
	});

	test("agy bucket whose reset time has passed is ignored as stale", () => {
		const agyQuota = quota({ "gemini-weekly": { remaining_fraction: 0.01, reset_time: PAST } });

		expect(health("agy-gemini", { agyQuota }).usable).toBe(true);
	});

	test("agy cache older than the shortest quota window is unknown, so reset-less buckets cannot block forever", () => {
		const old = new Date(now - DEFAULT_EXHAUSTED_MS - 60_000).toISOString();
		const agyQuota = quota({ "gemini-weekly": { remaining_fraction: 0.01 } }, old);

		expect(health("agy-gemini", { agyQuota })).toEqual({ usable: true, summary: "quota unknown (no recent statusLine reading)" });
	});

	test("no statusLine cache is usable instead of blocking all agy workers", () => {
		const result = health("agy-gemini", {});

		expect(result).toEqual({ usable: true, summary: "quota unknown (no recent statusLine reading)" });
		expect(result.remaining).toBeUndefined();
	});

	test("buckets of the other agy pool do not affect this pool", () => {
		const agyQuota = quota({ "3p-weekly": { remaining_fraction: 0.01, reset_time: FUTURE } });

		expect(health("agy-gemini", { agyQuota }).usable).toBe(true);
		expect(health("agy-3p", { agyQuota }).usable).toBe(false);
		expect(health("agy-gemini", { agyQuota: quota({}) }).summary).toBe("quota unknown (no live reading for this pool)");
	});
});

describe("isEligible", () => {
	const model = (tier) => ({ tier });

	test("a higher tier may serve a lower-tier role", () => {
		expect(isEligible({ tier: "mid" }, model("top"), tiers)).toBe(true);
		expect(isEligible({ tier: "mid" }, model("cheap"), tiers)).toBe(false);
	});

	test("orchestrator matches only itself, so a top model never runs plan-build", () => {
		expect(isEligible({ tier: "orchestrator" }, model("orchestrator"), tiers)).toBe(true);
		expect(isEligible({ tier: "orchestrator" }, model("top"), tiers)).toBe(false);
		expect(isEligible({ tier: "top" }, model("orchestrator"), tiers)).toBe(false);
	});
});

describe("skipReason", () => {
	const usable = { usable: true, summary: "" };
	const ctx = { pools, installedAgents: ["antigravity"], health: new Map([["agy-gemini", usable]]) };
	const gemini = { agent: "antigravity", model: "gemini-4-neon" };

	test("names why a model is rejected and never blames the self pool", () => {
		const unhealthy = new Map([["agy-gemini", { usable: false, summary: "gemini-5h 2% left" }]]);

		expect(skipReason({ agent: "codex", model: "a" }, ctx)).toBe("codex not installed");
		expect(skipReason(gemini, { ...ctx, health: unhealthy })).toBe("agy-gemini unusable: gemini-5h 2% left");
		expect(skipReason(gemini, { ...ctx, selfPool: "agy-gemini" })).toBeUndefined();
	});
});

describe("pickCandidate", () => {
	const usable = (remaining) => ({ usable: true, summary: "", remaining });
	const baseCtx = (healthByPool, extra = {}) => ({
		tiers,
		models: presets.models,
		pools,
		installedAgents: ["antigravity"],
		selfPool: undefined,
		health: new Map(Object.entries(healthByPool)),
		...extra,
	});
	const build = presets.roles.build;
	const pickedModel = (role, ctx) => pickCandidate(role, ctx)?.candidate.model;

	test("lowest tier beats a healthier pool", () => {
		const models = [
			{ agent: "antigravity", model: "claude-opus-5-5", tier: "top" },
			{ agent: "antigravity", model: "gemini-3.8-flash", tier: "cheap" },
		];
		const ctx = baseCtx({ "agy-gemini": usable(0.2), "agy-3p": usable(0.9) }, { models });

		expect(pickedModel({ tier: "cheap" }, ctx)).toBe("gemini-3.8-flash");
	});

	test("same tier is broken by the healthier pool", () => {
		const ctx = baseCtx({ "agy-gemini": usable(0.2), "agy-3p": usable(0.9) });

		expect(pickedModel(presets.roles["review-deep"], ctx)).toBe("claude-opus-5-5");
		expect(pickedModel(build, baseCtx({ "agy-gemini": usable(0.9), "agy-3p": usable(0.2) }))).toBe("gemini-4-hydrogen");
	});

	test("unknown remaining ranks below any known value", () => {
		const ctx = baseCtx({ "agy-gemini": usable(undefined), "agy-3p": usable(0.01) });

		expect(pickedModel(build, ctx)).toBe("claude-sonnet-5-5");
	});

	test("an equally healthy tie falls back to models order", () => {
		const ctx = baseCtx({ "agy-gemini": usable(0.5), "agy-3p": usable(0.5) });

		expect(pickedModel(build, ctx)).toBe("gemini-4-hydrogen");
	});

	test("a role takes a higher tier when its own tier has no usable pool", () => {
		const ctx = baseCtx({ "agy-gemini": usable(0.9), "agy-3p": { usable: false, summary: "" } });

		expect(pickedModel(presets.roles.scout, ctx)).toBe("gemini-3.8-flash");
		expect(pickedModel(build, baseCtx({ "agy-gemini": { usable: false, summary: "" }, "agy-3p": usable(0.9) }))).toBe("claude-sonnet-5-5");
	});

	test("self pool ranks after other pools instead of being skipped", () => {
		const ctx = baseCtx({ "agy-gemini": usable(0.9), "agy-3p": usable(0.1) }, { selfPool: "agy-gemini" });

		expect(pickedModel(build, ctx)).toBe("claude-sonnet-5-5");
		expect(pickCandidate(build, ctx).isLastResort).toBe(false);
	});

	test("self pool still serves the role when it is the only usable pool", () => {
		const ctx = baseCtx({ "agy-gemini": usable(0.9), "agy-3p": { usable: false, summary: "" } }, { selfPool: "agy-gemini" });

		expect(pickCandidate(build, ctx)).toMatchObject({ candidate: { model: "gemini-4-hydrogen" }, isLastResort: true });
	});

	test("avoided pool ranks after every other pool, lowest tier first within the group", () => {
		const ctx = baseCtx({ "agy-gemini": usable(0.9), "agy-3p": usable(0.1) }, { avoidPools: ["agy-3p"] });

		expect(pickedModel(presets.roles["review-deep"], ctx)).toBe("gemini-4-carbon");
		expect(pickedModel(build, ctx)).toBe("gemini-4-hydrogen");
		expect(pickedModel(build, { ...ctx, avoidPools: ["agy-3p", "agy-gemini"] })).toBe("gemini-4-hydrogen");
	});

	test("fixedEffort omits effort, otherwise the role effort or the override applies", () => {
		const ctx = baseCtx({ "agy-gemini": usable(0.9), "agy-3p": usable(0.9) });

		expect(pickCandidate(presets.roles.scout, { ...ctx, health: new Map([["agy-3p", usable(1)]]) }).candidate).toEqual({
			agent: "antigravity",
			model: "gpt-oss-120b-medium",
			effort: undefined,
		});
		expect(pickCandidate(build, ctx).candidate.effort).toBe("medium");
		expect(pickCandidate(build, { ...ctx, effort: "high" }).candidate.effort).toBe("high");
		expect(pickCandidate(presets.roles["plan-build"], ctx).candidate.effort).toBeUndefined();
	});

	test("skips an agent that is not installed", () => {
		expect(pickCandidate(build, baseCtx({ "agy-gemini": usable(1) }, { installedAgents: [] }))).toBeUndefined();
	});
});
