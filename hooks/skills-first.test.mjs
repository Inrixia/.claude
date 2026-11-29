import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { loadedSkill, requiredSkills } from "./skills-first.mjs";

const HOOK = join(import.meta.dirname, "skills-first.mjs");
const SESSION = `test-${Date.now()}`;

let root;
let repo;
let home;

const run = (tool_name, tool_input, session = SESSION, agent_id) =>
	spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify({ session_id: session, agent_id, tool_name, tool_input }),
		encoding: "utf8",
		env: { ...process.env, CLAUDE_CONFIG_DIR: home },
	}).stdout;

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
	for (const id of [SESSION, `${SESSION}-other`, `${SESSION}-sub`]) {
		rmSync(join(tmpdir(), "skills-first", id), { force: true });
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
		expect(edit("src/a.ts")).toMatch(/Skill tool: `code-design`, `typescript`/);
	});

	test("never blocks non-code edit", () => {
		expect(edit("README.md")).toBe("");
	});

	test("never blocks file outside a git repo", () => {
		expect(run("Write", { file_path: join(root, "scratch.ts") })).toBe("");
	});

	test("skips skills installed nowhere", () => {
		expect(edit("lib.rs")).toMatch(/`code-design`\./);
	});

	test("unlocks code edit after Skill tool and SKILL.md read", () => {
		run("Skill", { skill: "code-design" });
		run("Read", { file_path: join(repo, ".agents", "skills", "typescript", "SKILL.md") });

		expect(edit("src/a.ts")).toBe("");
	});

	test("requires vitest for test files", () => {
		expect(edit("src/a.test.ts")).toMatch(/`vitest`/);
	});

	test("requires home-installed skill", () => {
		expect(edit("src/App.tsx")).toMatch(/`react`/);
	});

	test("isolates loaded skill state per session", () => {
		expect(edit("src/a.ts", `${SESSION}-other`)).toMatch(/code-design/);
	});

	test("requires subagents to load their own skills", () => {
		expect(run("Edit", { file_path: join(repo, "src/a.ts") }, SESSION, "sub")).toMatch(/code-design/);
	});

	test("records skill load from relative skills/ path", () => {
		expect(loadedSkill({ path: "skills/code-design/SKILL.md" })).toBe("code-design");
	});
});
