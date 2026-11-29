// Pure policy: which pool a worker draws from, whether the pool has quota, which candidate to start.
export const MAX_USED_PERCENT = 90;
export const MIN_REMAINING_FRACTION = 0.1;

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
	};
};

const agyBucketHealth = (pool, agyQuota, now) => {
	if (!agyQuota) return { usable: true, summary: "quota unknown (no statusLine reading)" };

	const isLive = (bucket) => bucket?.reset_time == null || new Date(bucket.reset_time) > now;
	const buckets = pool.agyBuckets.map((id) => [id, agyQuota.buckets[id]]).filter(([, bucket]) => isLive(bucket));
	const left = buckets.filter(([, bucket]) => bucket?.remaining_fraction != null);
	if (left.length === 0) return { usable: true, summary: "quota unknown (no live reading for this pool)" };

	const ageHours = Math.floor((now - new Date(agyQuota.at)) / 3_600_000);
	const detail = left.map(([id, bucket]) => `${id} ${percent(bucket.remaining_fraction)}`).join(" ");
	return {
		usable: left.every(([, bucket]) => bucket.remaining_fraction >= MIN_REMAINING_FRACTION),
		summary: `${detail} left (statusLine ${ageHours}h ago)`,
	};
};

export const poolHealth = (pool, { rateLimits, agyQuota, exhausted, now }) => {
	const hasExhaustedMark = pool.id in exhausted;
	const until = exhausted[pool.id];
	if (hasExhaustedMark && (until == null || new Date(until) > now)) {
		return { usable: false, summary: `exhausted until ${until ?? "session"}` };
	}

	if (pool.rateLimit) return rateLimitHealth(pool, rateLimits);
	if (pool.agyBuckets) return agyBucketHealth(pool, agyQuota, now);
	return { usable: true, summary: "no quota source" };
};

/** Why a candidate cannot start, or undefined when it can. */
export const skipReason = (candidate, { pools, installedAgents, selfPool, health }) => {
	const pool = poolOf(pools, candidate);
	if (!installedAgents.includes(candidate.agent)) return `${candidate.agent} not installed`;
	if (pool === selfPool) return `${pool} is the coordinator's own pool`;

	const poolStatus = health.get(pool);
	if (!poolStatus?.usable) return `${pool} unusable: ${poolStatus?.summary ?? "unknown pool"}`;
};

export const pickCandidate = (role, context) => {
	const candidate = role.candidates.find((c) => skipReason(c, context) == null);
	if (candidate) return { candidate, pool: poolOf(context.pools, candidate) };
};
