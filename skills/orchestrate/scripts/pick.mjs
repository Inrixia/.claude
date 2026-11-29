// Pure policy: which pool a worker draws from, whether the pool has quota, which model to start.
export const MAX_USED_PERCENT = 90;
export const MIN_REMAINING_FRACTION = 0.1;
// The shortest quota window (agy and Claude 5h buckets): a mark or a statusLine reading older than this is stale.
export const DEFAULT_EXHAUSTED_MS = 5 * 3_600_000;
export const APPROVAL_WINDOW_MS = 30 * 60_000;

const ORCHESTRATOR_TIER = "orchestrator";
const UNKNOWN_REMAINING = -1;

const percent = (fraction) => `${Math.round(fraction * 100)}%`;

export const poolOf = (pools, { agent, model }) => {
	const pool = pools.find((p) => p.agent === agent && (p.models == null || new RegExp(p.models, "i").test(model ?? "")));
	return pool?.id ?? agent;
};

const rateLimitHealth = (pool, rateLimits) => {
	const limit = rateLimits[pool.rateLimit];
	if (limit?.status !== "ok") return { usable: false, summary: limit?.error ?? "rate limit unavailable" };

	const sessionUsed = limit.session?.usedPercent ?? 0;
	const weeklyUsed = limit.weekly?.usedPercent ?? 0;
	return {
		usable: sessionUsed < MAX_USED_PERCENT && weeklyUsed < MAX_USED_PERCENT,
		summary: `session ${sessionUsed}% weekly ${weeklyUsed}% used`,
		remaining: 1 - Math.max(sessionUsed, weeklyUsed) / 100,
	};
};

const agyBucketHealth = (pool, agyQuota, now) => {
	const isStale = agyQuota && now - new Date(agyQuota.at) > DEFAULT_EXHAUSTED_MS;
	if (!agyQuota || isStale) return { usable: true, summary: "quota unknown (no recent statusLine reading)" };

	const isLive = (bucket) => bucket?.reset_time == null || new Date(bucket.reset_time) > now;
	const buckets = pool.agyBuckets.map((id) => [id, agyQuota.buckets[id]]).filter(([, bucket]) => isLive(bucket));
	const left = buckets.filter(([, bucket]) => bucket?.remaining_fraction != null);
	if (left.length === 0) return { usable: true, summary: "quota unknown (no live reading for this pool)" };

	const ageHours = Math.floor((now - new Date(agyQuota.at)) / 3_600_000);
	const detail = left.map(([id, bucket]) => `${id} ${percent(bucket.remaining_fraction)}`).join(" ");
	const remaining = Math.min(...left.map(([, bucket]) => bucket.remaining_fraction));
	return {
		usable: remaining >= MIN_REMAINING_FRACTION,
		summary: `${detail} left (statusLine ${ageHours}h ago)`,
		remaining,
	};
};

/** `remaining` (0..1) is set when the pool's quota is known. */
export const poolHealth = (pool, { rateLimits, agyQuota, exhausted, now }) => {
	const until = exhausted[pool.id];
	if (until != null && new Date(until) > now) return { usable: false, summary: `exhausted until ${until}` };

	if (pool.rateLimit) return rateLimitHealth(pool, rateLimits);
	if (pool.agyBuckets) return agyBucketHealth(pool, agyQuota, now);
	return { usable: true, summary: "no quota source" };
};

/** A role takes its own tier or any higher one; `orchestrator` matches only itself. */
export const isEligible = (role, model, tiers) => {
	const roleIndex = tiers.indexOf(role.tier);
	const modelIndex = tiers.indexOf(model.tier);
	if (roleIndex < 0 || modelIndex < 0) return model.tier === role.tier;
	return modelIndex >= roleIndex;
};

/** Why a model cannot start, or undefined when it can. */
export const skipReason = (model, { pools, installedAgents, health }) => {
	const pool = poolOf(pools, model);
	if (!installedAgents.includes(model.agent)) return `${model.agent} not installed`;

	const poolStatus = health.get(pool);
	if (!poolStatus?.usable) return `${pool} unusable: ${poolStatus?.summary ?? "unknown pool"}`;
};

export const eligibleModels = (role, { tiers, models }) => models.filter((model) => isEligible(role, model, tiers));

/**
 * Lowest tier first, then the healthier pool, then `models` order. Models in `selfPool` or an `avoidPools`
 * pool rank after every other pool's models. `effort` overrides the role's effort except for fixedEffort models.
 */
export const pickCandidate = (role, context) => {
	const { tiers, pools, selfPool, avoidPools = [], health, effort } = context;
	const lastResortPools = new Set([selfPool, ...avoidPools]);

	const ranked = eligibleModels(role, context)
		.filter((model) => skipReason(model, context) == null)
		.map((model, order) => {
			const pool = poolOf(pools, model);
			return { model, pool, order, isLastResort: lastResortPools.has(pool), remaining: health.get(pool).remaining ?? UNKNOWN_REMAINING };
		})
		.toSorted(
			(a, b) =>
				a.isLastResort - b.isLastResort ||
				tiers.indexOf(a.model.tier) - tiers.indexOf(b.model.tier) ||
				b.remaining - a.remaining ||
				a.order - b.order,
		);

	const best = ranked[0];
	if (!best) return undefined;

	const { agent, model, fixedEffort } = best.model;
	return { candidate: { agent, model, effort: fixedEffort ? undefined : (effort ?? role.effort) }, pool: best.pool, isLastResort: best.isLastResort };
};
