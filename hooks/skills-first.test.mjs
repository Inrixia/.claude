// Run: node ~/.claude/hooks/skills-first.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requiredSkills } from "./skills-first.mjs";

const HOOK = join(import.meta.dirname, "skills-first.mjs");
const T = mkdtempSync(join(tmpdir(), "skills-first-test-"));
const repo = join(T, "repo");
const home = join(T, "home");
const skill = (dir, name) => {
	mkdirSync(join(dir, name), { recursive: true });
	writeFileSync(join(dir, name, "SKILL.md"), "");
};
mkdirSync(join(repo, ".git"), { recursive: true });
for (const name of ["code-design", "typescript", "vitest"]) skill(join(repo, ".agents", "skills"), name);
skill(join(home, "skills"), "react");

const s = `test-${Date.now()}`;
const run = (tool_name, tool_input, session = s, agent_id) =>
	spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify({ session_id: session, agent_id, tool_name, tool_input }),
		encoding: "utf8",
		env: { ...process.env, CLAUDE_CONFIG_DIR: home },
	}).stdout;
const edit = (file, session) => run("Edit", { file_path: join(repo, file) }, session);

try {
	assert.deepEqual(requiredSkills("a/b.test.tsx"), ["code-design", "code-readability", "typescript", "react", "vitest"]);
	assert.deepEqual(requiredSkills("lib.rs"), ["code-design", "code-readability", "rust"]);
	assert.deepEqual(requiredSkills("README.md"), [], "non-code needs no skill");

	assert.match(edit("src/a.ts"), /Skill tool: `code-design`, `typescript`/, "code edit blocked before skills load");
	assert.equal(edit("README.md"), "", "non-code edit never blocked");
	assert.equal(run("Write", { file_path: join(T, "scratch.ts") }), "", "file outside a git repo never blocked");
	assert.match(edit("lib.rs"), /`code-design`\./, "skill installed nowhere (rust) is not required");

	run("Skill", { skill: "code-design" });
	run("Read", { file_path: join(repo, ".agents", "skills", "typescript", "SKILL.md") });
	assert.equal(edit("src/a.ts"), "", "unlocked by Skill tool and SKILL.md read");
	assert.match(edit("src/a.test.ts"), /`vitest`/, "test file also needs vitest");
	assert.match(edit("src/App.tsx"), /`react`/, "home-installed skill is required");
	assert.match(edit("src/a.ts", `${s}-other`), /code-design/, "state is per session");
	assert.match(run("Edit", { file_path: join(repo, "src/a.ts") }, s, "sub"), /code-design/, "subagent loads its own skills");
	console.log("ok 13 checks");
} finally {
	rmSync(T, { recursive: true, force: true });
	for (const id of [s, `${s}-other`, `${s}-sub`]) rmSync(join(tmpdir(), "skills-first", id), { force: true });
}
