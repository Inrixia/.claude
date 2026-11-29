import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { quotaLine, statusLine } from "./agy-statusline.mjs";
import { readState } from "./state.mjs";

const SCRIPT = join(import.meta.dirname, "agy-statusline.mjs");
const run = (input, dir) =>
	spawnSync(process.execPath, [SCRIPT], { input, encoding: "utf8", env: { ...process.env, ORCHESTRATE_STATE_DIR: dir } });
const newDir = () => mkdtempSync(join(tmpdir(), "agy-statusline-"));

describe("agy-statusline", () => {
	test("caches quota and prints one line per payload", () => {
		const dir = newDir();
		const quota = {
			"gemini-weekly": { remaining_fraction: 0.19, reset_time: "2099-01-01T00:00:00Z" },
			"3p-weekly": { remaining_fraction: 0.5 },
			credits: { remaining_amount: 3 },
		};

		const { stdout, status } = run(JSON.stringify({ quota }), dir);

		expect(status).toBe(0);
		expect(stdout).toBe("gemini-weekly 19%  3p-weekly 50%\n");
		process.env.ORCHESTRATE_STATE_DIR = dir;
		expect(readState().agyQuota.buckets).toEqual(quota);
	});

	test("bad JSON prints nothing and exits 0 so agy keeps the status line enabled", () => {
		const { stdout, status } = run("{nope", newDir());

		expect(status).toBe(0);
		expect(stdout).toBe("");
	});

	test("payload without quota neither prints nor overwrites the cache", () => {
		const dir = newDir();
		const { stdout, status } = run(JSON.stringify({ quota: {} }), dir);

		expect(status).toBe(0);
		expect(stdout).toBe("");
		process.env.ORCHESTRATE_STATE_DIR = dir;
		expect(readState().agyQuota).toBeUndefined();
	});

	test("buckets without remaining_fraction are left out of the line", () => {
		expect(quotaLine({ a: { remaining_amount: 1 } })).toBe("");
	});

	test("statusLine caches quota in process and returns the line", () => {
		process.env.ORCHESTRATE_STATE_DIR = newDir();

		expect(statusLine(JSON.stringify({ quota: { x: { remaining_fraction: 0.5 } } }))).toBe("x 50%");
		expect(statusLine("{}")).toBe("");
		expect(readState().agyQuota.buckets).toEqual({ x: { remaining_fraction: 0.5 } });
	});

	test("null bucket entries cannot crash the line or poison the cache", () => {
		process.env.ORCHESTRATE_STATE_DIR = newDir();

		expect(quotaLine({ gone: null, x: { remaining_fraction: 0.5 } })).toBe("x 50%");
		expect(statusLine(JSON.stringify({ quota: { gone: null, x: { remaining_fraction: 0.5 } } }))).toBe("x 50%");
		expect(readState().agyQuota.buckets).toEqual({ x: { remaining_fraction: 0.5 } });
		expect(statusLine(JSON.stringify({ quota: { gone: null } }))).toBe("");
		expect(statusLine(JSON.stringify({ quota: "oops" }))).toBe("");
	});
});
