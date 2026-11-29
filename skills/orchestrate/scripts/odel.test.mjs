import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { APPROVAL_WINDOW_MS, DEFAULT_EXHAUSTED_MS } from "./pick.mjs";
import presets from "./presets.json" with { type: "json" };
import { readState, updateState } from "./state.mjs";

// odel reads ORCA_CLI_COMMAND at import: point it at node so a start fails fast instead of reaching a real orca.
process.env.ORCA_CLI_COMMAND = process.execPath;
const { composeSpec, detectSelfPool, main, orcaJson, parseArgs, printStatus, roleArgsProblem, specName, workerStartArgs } =
	await import("./odel.mjs");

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

	test("--avoid repeats and collects every pool", () => {
		expect(parseArgs(["review", "--avoid", "agy-3p", "--avoid", "codex", "a.md"]).flags.avoid).toEqual(["agy-3p", "codex"]);
	});

	test("a value flag followed by another flag or nothing throws instead of swallowing it", () => {
		expect(() => parseArgs(["build", "--model", "--dry"])).toThrow(/--model needs a value/);
		expect(() => parseArgs(["build", "a.md", "--effort"])).toThrow(/--effort needs a value/);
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
	test("lists pools with self/avoid marks, models, and the picked model per role", () => {
		const usable = { usable: true, summary: "ok", remaining: 0.5 };
		const context = {
			tiers: presets.tiers,
			models: presets.models,
			pools: presets.pools,
			installedAgents: ["antigravity"],
			selfPool: "agy-gemini",
			avoidPools: ["codex"],
			health: new Map(presets.pools.map((pool) => [pool.id, usable])),
		};
		process.env.ORCHESTRATE_STATE_DIR = tempDir();
		const log = vi.spyOn(console, "log").mockImplementation(() => {});

		printStatus(context);

		const lines = log.mock.calls.map(([line]) => line);
		expect(lines).toContain("coordinator pool: agy-gemini");
		expect(lines).toContain("pool agy-gemini (antigravity installed) [self]: ok");
		expect(lines).toContain("pool codex (codex not installed) [avoid]: ok");
		expect(lines).toContain("  models: gpt-oss-120b-medium(cheap), claude-sonnet-5-5(mid), claude-opus-5-5(top)");
		expect(lines).toContain("role build (mid, medium): antigravity/claude-sonnet-5-5:medium");
		expect(lines.find((l) => l.startsWith("role plan-build"))).toMatch(/\[last resort pool\]$/);
		log.mockRestore();
	});

	test("shows how long ago a pool was approved", () => {
		process.env.ORCHESTRATE_STATE_DIR = tempDir();
		updateState((s) => (s.approvals = { "claude-code": new Date(Date.now() - 5 * 60_000).toISOString() }));
		const usable = { usable: true, summary: "ok" };
		const log = vi.spyOn(console, "log").mockImplementation(() => {});

		printStatus({
			tiers: presets.tiers,
			models: presets.models,
			pools: presets.pools,
			installedAgents: [],
			health: new Map(presets.pools.map((pool) => [pool.id, usable])),
		});

		expect(log.mock.calls.map(([line]) => line).find((l) => l.startsWith("pool claude-code"))).toContain("[approved 5m ago]");
		log.mockRestore();
	});
});

describe("orcaJson", () => {
	test("nonzero exit throws with the command and stderr, not a JSON parse error", () => {
		expect(() => orcaJson("-e", "process.stderr.write('boom');process.exit(3)", "--")).toThrow(/exited 3: boom/);
	});

	test("non-JSON stdout throws with the output text", () => {
		expect(() => orcaJson("-e", "console.log('not json')", "--")).toThrow(/non-JSON output: not json/);
	});

	test("ok false throws and ok true returns the result", () => {
		expect(() => orcaJson("-e", "console.log('{\"ok\":false}')", "--")).toThrow(/failed/);
		expect(orcaJson("-e", "console.log('{\"ok\":true,\"result\":{\"a\":1}}')", "--")).toEqual({ a: 1 });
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
		expect(readState().exhausted).toEqual({ codex: "2099-01-01T00:00:00.000Z" });

		await main(["exhausted", "codex", "--clear"]);
		expect(readState().exhausted).toEqual({});
	});

	test("exhausted without --until defaults to the shortest quota window instead of never expiring", async () => {
		process.env.ORCHESTRATE_STATE_DIR = tempDir();
		const before = Date.now();

		await main(["exhausted", "codex"]);

		const until = new Date(readState().exhausted.codex).getTime();
		expect(until).toBeGreaterThanOrEqual(before + DEFAULT_EXHAUSTED_MS);
		expect(until).toBeLessThanOrEqual(Date.now() + DEFAULT_EXHAUSTED_MS);
	});

	test("exhausted rejects an unknown pool and lists the valid ones", async () => {
		await expect(main(["exhausted", "agy"])).rejects.toThrow(/unknown pool "agy"; valid pools: claude-code, agy-gemini/);
		await expect(main(["exhausted"])).rejects.toThrow(/unknown pool/);
	});

	test("exhausted rejects an unparsable --until so a typo cannot store an invalid mark", async () => {
		process.env.ORCHESTRATE_STATE_DIR = tempDir();

		await expect(main(["exhausted", "codex", "--until", "tomorrow-ish"])).rejects.toThrow(/not a date/);
		expect(readState().exhausted).toEqual({});
	});

	test.for([
		[["scout", "--dry", "--model", "m"], /no spec paths/],
		[["scout", "--dry", "--agent", "claude", "a.md"], /--agent needs --model/],
		[["scout", "--model"], /--model needs a value/],
		[["scout", "--model", "--dry", "a.md"], /--model needs a value/],
	])("bad arguments %j exit 2 with usage", async ([argv, message]) => {
		expect(await main(argv)).toBe(2);
		expect(stderr()).toMatch(message);
		expect(stderr()).toContain("usage:");
	});

	test("two specs with the same worker name are rejected before any start", async () => {
		const first = writeSpec("orca-spec-same.md");
		const second = writeSpec("same.md");

		expect(await main(["scout", "--model", "m", first, second])).toBe(2);
		expect(stderr()).toContain('worker name "same"');
		expect(log).not.toHaveBeenCalled();
	});

	test("claude-code workers need a fresh user approval", async () => {
		process.env.ORCHESTRATE_STATE_DIR = tempDir();
		const spec = writeSpec("c.md");
		const start = () => main(["scout", "--agent", "claude", "--model", "opus", spec]);

		await expect(start()).rejects.toThrow(/ask the user, then run `odel approve claude-code`/);

		await main(["approve", "claude-code"]);
		expect(await start()).toBe(1);
		expect(stdout()).toMatch(/== c \(exit/);
	});

	test("an approval older than the window no longer counts", async () => {
		process.env.ORCHESTRATE_STATE_DIR = tempDir();
		updateState((s) => (s.approvals = { "claude-code": new Date(Date.now() - APPROVAL_WINDOW_MS - 60_000).toISOString() }));

		await expect(main(["scout", "--agent", "claude", "--model", "opus", writeSpec("o.md")])).rejects.toThrow(/need user approval/);
	});

	test("a dry run of a claude-code worker needs no approval", async () => {
		process.env.ORCHESTRATE_STATE_DIR = tempDir();

		expect(await main(["scout", "--dry", "--agent", "claude", "--model", "opus", writeSpec("d.md")])).toBe(0);
	});

	test("approve rejects an unknown pool", async () => {
		await expect(main(["approve", "nope"])).rejects.toThrow(/unknown pool/);
	});
});

describe("odel script", () => {
	test("entry point turns main's exit code into the process exit code", () => {
		const { status, stderr } = spawnSync(process.execPath, [join(import.meta.dirname, "odel.mjs"), "bogus"], { encoding: "utf8" });

		expect(status).toBe(2);
		expect(stderr).toContain("usage:");
	});
});
