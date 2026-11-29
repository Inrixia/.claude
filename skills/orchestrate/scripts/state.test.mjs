import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { readState, updateState } from "./state.mjs";

describe("state", () => {
	let dir;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "orchestrate-state-"));
		process.env.ORCHESTRATE_STATE_DIR = dir;
	});

	test("missing file reads as empty state instead of throwing", () => {
		expect(readState()).toEqual({ exhausted: {} });
	});

	test("updates persist and keep earlier fields", () => {
		updateState((s) => (s.exhausted.codex = "2099-02-01T00:00:00Z"));
		updateState((s) => (s.exhausted["claude-code"] = "2099-01-01T00:00:00Z"));

		expect(readState().exhausted).toEqual({ codex: "2099-02-01T00:00:00Z", "claude-code": "2099-01-01T00:00:00Z" });
	});

	test("creates the state dir when absent", () => {
		process.env.ORCHESTRATE_STATE_DIR = join(dir, "nested", "dir");
		updateState((s) => (s.exhausted.codex = "2099-01-01T00:00:00Z"));

		expect(readState().exhausted.codex).toBe("2099-01-01T00:00:00Z");
	});

	test("corrupt file falls back to default so a half-written file cannot break picking", () => {
		writeFileSync(join(dir, "state.json"), "{not json");

		expect(readState()).toEqual({ exhausted: {} });
	});
});
