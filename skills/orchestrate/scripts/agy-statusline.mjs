#!/usr/bin/env node
// Reads agy's statusLine JSON payload (https://antigravity.google/docs/cli/statusline), caches quota for odel.
// Must always exit 0 quickly: agy disables the status line after repeated failures.
import { readFileSync } from "node:fs";
import { updateState } from "./state.mjs";

export const quotaLine = (quota) =>
	Object.entries(quota)
		.filter(([, bucket]) => bucket.remaining_fraction != null)
		.map(([id, bucket]) => `${id} ${Math.round(bucket.remaining_fraction * 100)}%`)
		.join("  ");

/** Caches the payload's quota and returns the status line text; empty when the payload has no quota. */
export const statusLine = (payload) => {
	const { quota } = JSON.parse(payload);
	if (!quota || Object.keys(quota).length === 0) return "";

	updateState((state) => {
		state.agyQuota = { at: new Date().toISOString(), buckets: quota };
	});
	return quotaLine(quota);
};

if (import.meta.main) {
	try {
		const line = statusLine(readFileSync(0, "utf8"));
		if (line) console.log(line);
	} catch {
		// Any failure prints nothing; a nonzero exit would count toward agy disabling the status line.
	}
}
