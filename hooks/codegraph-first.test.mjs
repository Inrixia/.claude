import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ensureIndexed, isCodegraphCommand, isSearchCommand } from "./codegraph-first.mjs";

const HOOK = join(import.meta.dirname, "codegraph-first.mjs");
const FLAG_DIR = join(tmpdir(), "claude-codegraph-first");

let root;
let indexedRepo;
let plainDir;
let repoCounter = 0;
let sessionCounter = 0;
const sessions = [];

const nextSession = () => {
	const id = `test-${Date.now()}-${++sessionCounter}`;
	sessions.push(id);
	return id;
};

const run = (input) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: "utf8" }).stdout;
const pre = (cwd, session, extra = {}) =>
	run({ hook_event_name: "PreToolUse", tool_name: "Grep", tool_input: {}, cwd, session_id: session, ...extra });
const isIndexed = (dir) => existsSync(join(dir, ".codegraph", "codegraph.db"));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "ignore" });

const createRepo = (name = `repo-${++repoCounter}`) => {
	const dir = join(root, name);
	mkdirSync(dir);
	writeFileSync(join(dir, "a.ts"), "export const a = () => 1;\n");
	git(dir, "init", "-q");
	git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "x", "--allow-empty");
	git(dir, "add", ".");
	git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a");
	return dir;
};

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "cg-test-"));
	indexedRepo = createRepo("indexed");
	ensureIndexed(indexedRepo);
	plainDir = join(root, "plain");
	mkdirSync(plainDir);
}, 30_000);

afterAll(async () => {
	// codegraph.db appears when init starts; the detached SessionStart init can hold files briefly after
	await rm(root, { recursive: true, force: true, maxRetries: 120, retryDelay: 500 });
	for (const id of sessions) {
		rmSync(join(FLAG_DIR, `${id}-main`), { force: true });
	}
}, 65_000);

describe("codegraph-first", () => {
	test("indexes an unindexed repo on first search", () => {
		const repo = createRepo();

		expect(pre(repo, nextSession())).toMatch(/Built a CodeGraph index/);
		expect(isIndexed(repo)).toBe(true);
	});

	test("blocks search in an indexed repo before a CodeGraph call", () => {
		expect(pre(indexedRepo, nextSession())).toMatch(/Query it first/);
	});

	test("unlocks search after a CodeGraph call", () => {
		const session = nextSession();
		run({ hook_event_name: "PostToolUse", tool_name: "mcp__codegraph__codegraph_explore", tool_input: {}, cwd: indexedRepo, session_id: session });

		expect(pre(indexedRepo, session)).toBe("");
	});

	test("gives a nested worktree its own index rather than the parent's", () => {
		const worktree = join(indexedRepo, ".claude", "worktrees", "wt-nested");
		git(indexedRepo, "worktree", "add", "-q", worktree, "-b", "wt-nested");

		expect(pre(worktree, nextSession())).toMatch(/Built a CodeGraph index for .*wt-nested/);
		expect(isIndexed(worktree)).toBe(true);
	});

	test("leaves non-git directories untouched", () => {
		expect(pre(plainDir, nextSession())).toBe("");
		expect(isIndexed(plainDir)).toBe(false);
	});

	test("allows non-search Bash commands containing grep", () => {
		const session = nextSession();
		expect(run({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm ls | grep x" }, cwd: indexedRepo, session_id: session })).toBe("");
	});

	test("blocks search Bash commands before a CodeGraph call", () => {
		const session = nextSession();
		expect(run({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rg foo" }, cwd: indexedRepo, session_id: session })).toMatch(/Query it first/);
		expect(run({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "cd sub && rg foo" }, cwd: indexedRepo, session_id: session })).toMatch(/Query it first/);
	});

	test("never blocks CodeGraph queries and indexes unindexed mid-session worktrees first", () => {
		const worktree = join(indexedRepo, ".claude", "worktrees", "wt-mid");
		git(indexedRepo, "worktree", "add", "-q", worktree, "-b", "wt-mid");
		const explore = { hook_event_name: "PreToolUse", tool_name: "mcp__codegraph__codegraph_explore", tool_input: { projectPath: worktree, query: "a" } };

		expect(run({ ...explore, cwd: indexedRepo, session_id: nextSession() })).toBe("");
		expect(isIndexed(worktree)).toBe(true);
	});

	test("does nothing on SessionStart for an already indexed repo", () => {
		expect(run({ hook_event_name: "SessionStart", cwd: indexedRepo, session_id: nextSession() })).toBe("");
	});

	test("builds index in the background on SessionStart for an unindexed repo", async () => {
		const repo = createRepo();

		expect(run({ hook_event_name: "SessionStart", cwd: repo, session_id: nextSession() })).toMatch(/building in the background/);
		await expect.poll(() => isIndexed(repo), { timeout: 30_000, interval: 500 }).toBe(true);
	}, 35_000);

	test.for([
		["rg x | head", true],
		["false || rg x", true],
		["cd x && rg foo", true],
		["git -C d grep x", true],
		['bash -c "rg x | head"', true],
		["npm ls | grep x", false],
		["git log | grep x", false],
	])("classifies search command %s as %s", ([cmd, expected]) => {
		expect(isSearchCommand(cmd)).toBe(expected);
	});

	test.for([
		["cd sub && codegraph explore q", true],
		["CODEGRAPH.EXE explore q", true],
		["echo codegraph explore q", false],
	])("classifies codegraph command %s as %s", ([cmd, expected]) => {
		expect(isCodegraphCommand(cmd)).toBe(expected);
	});
});
