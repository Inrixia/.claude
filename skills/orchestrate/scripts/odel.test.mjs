import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import presets from "./presets.json" with { type: "json" };
import { readState } from "./state.mjs";

// odel reads ORCA_CLI_COMMAND at import: point it at node so a start fails fast instead of reaching a real orca.
process.env.ORCA_CLI_COMMAND = process.execPath;
const { composeSpec, detectSelfPool, main, parseArgs, printStatus, specName, workerStartArgs } = await import("./odel.mjs");

const tempDir = () => mkdtempSync(join(tmpdir(), "odel-test-"));
const writeSpec = (fileName, text = "find it") => {
	const specPath = join(tempDir(), fileName);
	writeFileSync(specPath, text);
	return specPath;
};

describe("parseArgs", () => {
	test("splits role, flags, specs and extra worker-start flags", () => {
		const parsed = parseArgs(["scout", "--model", "m", "--effort", "low", "--dry", "a.md", "b.md", "--", "--base-branch", "x"]);

		expect(parsed).toEqual({
			command: "scout",
			flags: { model: "m", effort: "low", dry: true },
			positionals: ["a.md", "b.md"],
			extra: ["--base-branch", "x"],
		});
	});

	test("flags after the specs still parse", () => {
		expect(parseArgs(["build", "a.md", "--agent", "claude"]).flags.agent).toBe("claude");
	});

	test("--worktree takes a selector value instead of treating it as a spec", () => {
		const parsed = parseArgs(["review", "--worktree", "path:/w/x", "a.md"]);

		expect(parsed.flags.worktree).toBe("path:/w/x");
		expect(parsed.positionals).toEqual(["a.md"]);
	});

	test("unknown flag throws instead of being passed to orca as a spec", () => {
		expect(() => parseArgs(["build", "--bogus", "a.md"])).toThrow(/unknown flag --bogus/);
	});
});

describe("specName", () => {
	test.for([
		["/tmp/orca-spec-fix-login.md", "fix-login"],
		["C:\\specs\\my spec_v2.md", "my-spec-v2"],
		["plain.md", "plain"],
	])("%s gives a safe worktree name", ([path, name]) => {
		expect(specName(path)).toBe(name);
	});
});

describe("composeSpec", () => {
	test("appends role rules and the report contract after the spec", () => {
		const role = presets.roles.scout;

		expect(composeSpec("do it", role)).toBe(`do it\n\n---\n${role.rules}\n${presets.contract}\n`);
	});
});

describe("workerStartArgs", () => {
	const base = { roleName: "build", name: "x", specFile: "/t/x.md", extra: ["--flag"] };
	const candidate = { agent: "antigravity", model: "gemini-4-neon", effort: "medium" };

	test("new-child names the worktree and passes effort and extra flags", () => {
		const args = workerStartArgs({ ...base, worktree: "new-child", candidate });

		expect(args).toEqual([
			...["orchestration", "worker-start", "--environment", "local", "--agent", "antigravity"],
			...["--model", "gemini-4-neon", "--effort", "medium", "--worktree", "new-child"],
			...["--task-title", "build: x", "--spec-file", "/t/x.md", "--name", "x", "--flag"],
		]);
	});

	test("current worktree gets no --name and a missing effort is omitted", () => {
		const args = workerStartArgs({ ...base, worktree: "current", candidate: { agent: "antigravity", model: "m" } });

		expect(args).not.toContain("--name");
		expect(args).not.toContain("--effort");
	});

	test("an existing worktree selector is passed through without --name", () => {
		const args = workerStartArgs({ ...base, worktree: "name:feature-x", candidate });

		expect(args).toContain("name:feature-x");
		expect(args).not.toContain("--name");
	});
});

describe("detectSelfPool", () => {
	test("flag wins, then Claude Code env, then agy env", () => {
		expect(detectSelfPool({ self: "codex" }, { CLAUDECODE: "1" })).toBe("codex");
		expect(detectSelfPool({}, { CLAUDECODE: "1", ANTIGRAVITY_AGENT: "1" })).toBe("claude-code");
		expect(detectSelfPool({}, { ANTIGRAVITY_AGENT: "1" })).toBe("agy-gemini");
		expect(detectSelfPool({}, {})).toBeUndefined();
	});
});

describe("printStatus", () => {
	test("lists pools and the picked candidate per role, or none available", () => {
		const usable = { usable: true, summary: "ok" };
		const context = {
			pools: presets.pools,
			installedAgents: ["antigravity"],
			selfPool: "agy-gemini",
			health: new Map(presets.pools.map((pool) => [pool.id, usable])),
		};
		const log = vi.spyOn(console, "log").mockImplementation(() => {});

		printStatus(context);

		const lines = log.mock.calls.map(([line]) => line);
		expect(lines).toContain("coordinator pool: agy-gemini");
		expect(lines).toContain("pool codex (codex not installed): ok");
		expect(lines.find((l) => l.startsWith("role scout"))).toMatch(/^role scout: antigravity\/gpt-oss-120b-medium \(also: /);
		expect(lines.find((l) => l.startsWith("role plan-build"))).toMatch(/^role plan-build: none available/);
		log.mockRestore();
	});
});

describe("main", () => {
	let log;
	let error;
	beforeEach(() => {
		log = vi.spyOn(console, "log").mockImplementation(() => {});
		error = vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => vi.restoreAllMocks());

	const stdout = () => log.mock.calls.map(([text]) => text).join("\n");
	const stderr = () => error.mock.calls.map(([text]) => text).join("\n");

	test("dry run with --model prints argv and composed spec without live data or spawning orca", async () => {
		const spec = writeSpec("orca-spec-find-it.md");

		const code = await main(["scout", "--dry", "--model", "gemini-4-hydrogen", "--effort", "low", spec]);

		expect(code).toBe(0);
		expect(stdout()).toContain("== find-it");
		expect(stdout()).toContain("--task-title scout: find-it");
		expect(stdout()).toContain(`find it\n\n---\n${presets.roles.scout.rules}`);
	});

	test("--worktree replaces the role's worktree and suppresses --name in a dry run", async () => {
		const spec = writeSpec("wt.md");

		await main(["build", "--dry", "--model", "m", "--worktree", "name:feature-x", spec]);

		expect(stdout()).toContain("--worktree name:feature-x");
		expect(stdout()).not.toContain("--name wt");
	});

	test("missing spec exits 1 so a typo cannot pass as success", async () => {
		const code = await main(["scout", "--dry", "--model", "m", "nope.md"]);

		expect(code).toBe(1);
		expect(stderr()).toContain("missing spec");
	});

	test("failing start exits 1 and still reports the worker", async () => {
		const spec = writeSpec("s.md");

		const code = await main(["scout", "--model", "m", spec]);

		expect(code).toBe(1);
		expect(stdout()).toMatch(/== s \(exit [1-9]/);
	});

	test("starts every spec even when more than the parallel limit are given", async () => {
		const specs = Array.from({ length: 6 }, (_, i) => writeSpec(`w${i}.md`));

		await main(["scout", "--model", "m", ...specs]);

		expect(log.mock.calls.filter(([text]) => text.startsWith("== w"))).toHaveLength(6);
	});

	test("unknown role prints usage and exits 2", async () => {
		expect(await main(["bogus"])).toBe(2);
		expect(await main(["--bogus"])).toBe(2);
		expect(stderr()).toContain("usage:");
	});

	test("exhausted sets and clears a pool mark", async () => {
		process.env.ORCHESTRATE_STATE_DIR = tempDir();

		await main(["exhausted", "codex", "--until", "2099-01-01T00:00:00Z"]);
		expect(readState().exhausted).toEqual({ codex: "2099-01-01T00:00:00Z" });

		await main(["exhausted", "codex", "--clear"]);
		expect(readState().exhausted).toEqual({});
	});

	test("exhausted without a pool throws", async () => {
		await expect(main(["exhausted"])).rejects.toThrow(/needs a pool/);
	});
});

describe("odel script", () => {
	test("entry point turns main's exit code into the process exit code", () => {
		const { status, stderr } = spawnSync(process.execPath, [join(import.meta.dirname, "odel.mjs"), "bogus"], { encoding: "utf8" });

		expect(status).toBe(2);
		expect(stderr).toContain("usage:");
	});
});
