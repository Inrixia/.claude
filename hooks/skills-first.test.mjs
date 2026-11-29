import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { loadedSkill, requiredSkills } from "./skills-first.mjs";

const HOOK = join(import.meta.dirname, "skills-first.mjs");
const STATE_DIR = join(tmpdir(), "skills-first");

let root;
let repo;
let home;
let sessionCounter = 0;
const stateKeys = [];

const nextSession = () => {
	const id = `test-${Date.now()}-${++sessionCounter}`;
	stateKeys.push(id);
	return id;
};

const run = (tool_name, tool_input, session, agent_id) => {
	if (agent_id) stateKeys.push(`${session}-${agent_id}`);
	return spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify({ session_id: session, agent_id, tool_name, tool_input }),
		encoding: "utf8",
		env: { ...process.env, CLAUDE_CONFIG_DIR: home },
	}).stdout;
};

const edit = (file, session) => run("Edit", { file_path: join(repo, file) }, session);

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "skills-first-test-"));
	repo = join(root, "repo");
	home = join(root, "home");

	const installSkill = (dir, name) => {
		mkdirSync(join(dir, name), { recursive: true });
		writeFileSync(join(dir, name, "SKILL.md"), "");
	};

	mkdirSync(join(repo, ".git"), { recursive: true });
	for (const name of ["code-design", "typescript", "vitest"]) installSkill(join(repo, ".agents", "skills"), name);
	installSkill(join(home, "skills"), "react");
});

afterAll(() => {
	rmSync(root, { recursive: true, force: true });
	for (const key of stateKeys) {
		rmSync(join(STATE_DIR, key), { force: true });
	}
});

describe("requiredSkills", () => {
	test.for([
		["a/b.test.tsx", ["code-design", "code-readability", "typescript", "react", "vitest"]],
		["lib.rs", ["code-design", "code-readability", "rust"]],
		["README.md", []],
	])("returns required skills for %s", ([file, expected]) => {
		expect(requiredSkills(file)).toEqual(expected);
	});
});

describe("skills-first hook", () => {
	test("blocks code edit before skills load", () => {
		expect(edit("src/a.ts", nextSession())).toMatch(/Skill tool: `code-design`, `typescript`/);
	});

	test("never blocks non-code edit", () => {
		expect(edit("README.md", nextSession())).toBe("");
	});

	test("never blocks file outside a git repo", () => {
		expect(run("Write", { file_path: join(root, "scratch.ts") }, nextSession())).toBe("");
	});

	test("skips skills installed nowhere", () => {
		expect(edit("lib.rs", nextSession())).toMatch(/`code-design`\./);
	});

	test("unlocks code edit after Skill tool and SKILL.md read", () => {
		const session = nextSession();
		run("Skill", { skill: "code-design" }, session);
		run("Read", { file_path: join(repo, ".agents", "skills", "typescript", "SKILL.md") }, session);

		expect(edit("src/a.ts", session)).toBe("");
	});

	test("requires vitest for test files", () => {
		expect(edit("src/a.test.ts", nextSession())).toMatch(/`vitest`/);
	});

	test("requires home-installed skill", () => {
		expect(edit("src/App.tsx", nextSession())).toMatch(/`react`/);
	});

	test("isolates loaded skill state per session", () => {
		const loadedSession = nextSession();
		const freshSession = nextSession();
		run("Skill", { skill: "code-design" }, loadedSession);
		run("Read", { file_path: join(repo, ".agents", "skills", "typescript", "SKILL.md") }, loadedSession);

		expect(edit("src/a.ts", freshSession)).toMatch(/code-design/);
	});

	test("requires subagents to load their own skills", () => {
		const session = nextSession();
		run("Skill", { skill: "code-design" }, session);
		run("Read", { file_path: join(repo, ".agents", "skills", "typescript", "SKILL.md") }, session);

		expect(run("Edit", { file_path: join(repo, "src/a.ts") }, session, "sub")).toMatch(/code-design/);
	});

	test("records skill load from relative skills/ path", () => {
		expect(loadedSkill({ path: "skills/code-design/SKILL.md" })).toBe("code-design");
	});
});
