import { describe, expect, test } from "vitest";
import presets from "./presets.json" with { type: "json" };
import { MAX_USED_PERCENT, pickCandidate, poolHealth, poolOf, skipReason } from "./pick.mjs";

const { pools } = presets;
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
const quota = (buckets) => ({ at: "2025-12-31T22:00:00Z", buckets });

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
	test("session mark blocks the pool for the whole session", () => {
		const result = health("codex", { exhausted: { codex: null } });

		expect(result).toEqual({ usable: false, summary: "exhausted until session" });
	});

	test("mark with a future until blocks, a past until no longer does", () => {
		const rateLimits = { claude: okLimit(0, 0) };

		expect(health("claude-code", { rateLimits, exhausted: { "claude-code": FUTURE } }).usable).toBe(false);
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
		expect(below).toEqual({ usable: true, summary: "session 89% weekly 52% used" });
	});

	test("weekly usage over the threshold blocks even when the session is fresh", () => {
		expect(health("claude-code", { rateLimits: { claude: okLimit(0, 95) } }).usable).toBe(false);
	});

	test("agy bucket below the floor makes the pool unusable", () => {
		const agyQuota = quota({
			"gemini-weekly": { remaining_fraction: 0.05, reset_time: FUTURE },
			"gemini-5h": { remaining_fraction: 0.87, reset_time: FUTURE },
		});

		expect(health("agy-gemini", { agyQuota })).toEqual({
			usable: false,
			summary: "gemini-weekly 5% gemini-5h 87% left (statusLine 2h ago)",
		});
	});

	test("agy bucket whose reset time has passed is ignored as stale", () => {
		const agyQuota = quota({ "gemini-weekly": { remaining_fraction: 0.01, reset_time: PAST } });

		expect(health("agy-gemini", { agyQuota }).usable).toBe(true);
	});

	test("no statusLine cache is usable instead of blocking all agy workers", () => {
		expect(health("agy-gemini", {})).toEqual({ usable: true, summary: "quota unknown (no statusLine reading)" });
	});

	test("buckets of the other agy pool do not affect this pool", () => {
		const agyQuota = quota({ "3p-weekly": { remaining_fraction: 0.01, reset_time: FUTURE } });

		expect(health("agy-gemini", { agyQuota }).usable).toBe(true);
		expect(health("agy-3p", { agyQuota }).usable).toBe(false);
		expect(health("agy-gemini", { agyQuota: quota({}) }).summary).toBe("quota unknown (no live reading for this pool)");
	});
});

describe("pickCandidate", () => {
	const usable = { usable: true, summary: "" };
	const role = {
		candidates: [
			{ agent: "codex", model: "a" },
			{ agent: "antigravity", model: "gemini-x" },
			{ agent: "antigravity", model: "claude-y" },
		],
	};
	const ctx = {
		pools,
		installedAgents: ["codex", "antigravity"],
		selfPool: undefined,
		health: new Map([
			["codex", usable],
			["agy-gemini", usable],
			["agy-3p", usable],
		]),
	};

	test("picks the first candidate", () => {
		expect(pickCandidate(role, ctx)).toEqual({ candidate: role.candidates[0], pool: "codex" });
	});

	test("skips an agent that is not installed", () => {
		expect(pickCandidate(role, { ...ctx, installedAgents: ["antigravity"] }).pool).toBe("agy-gemini");
	});

	test("skips the coordinator's own pool so workers do not drain its quota", () => {
		expect(pickCandidate(role, { ...ctx, selfPool: "codex" }).pool).toBe("agy-gemini");
	});

	test("skips an unusable pool", () => {
		const unhealthy = new Map(ctx.health).set("codex", { usable: false, summary: "" }).set("agy-gemini", { usable: false, summary: "" });

		expect(pickCandidate(role, { ...ctx, health: unhealthy }).pool).toBe("agy-3p");
	});

	test("skipReason names why each candidate is rejected", () => {
		const unhealthy = new Map(ctx.health).set("agy-gemini", { usable: false, summary: "gemini-5h 2% left" });

		expect(skipReason(role.candidates[0], { ...ctx, installedAgents: [] })).toBe("codex not installed");
		expect(skipReason(role.candidates[0], { ...ctx, selfPool: "codex" })).toMatch(/own pool/);
		expect(skipReason(role.candidates[1], { ...ctx, health: unhealthy })).toBe("agy-gemini unusable: gemini-5h 2% left");
		expect(skipReason(role.candidates[0], ctx)).toBeUndefined();
	});

	test("returns undefined when nothing qualifies", () => {
		expect(pickCandidate(role, { ...ctx, installedAgents: [] })).toBeUndefined();
	});
});
