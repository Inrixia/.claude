// Run: node ~/.claude/hooks/codegraph-first.test.mjs   (uses the real codegraph CLI on temp repos)
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOOK = join(import.meta.dirname, "codegraph-first.mjs");
const T = mkdtempSync(join(tmpdir(), "cg-test-"));
const run = (input) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: "utf8" }).stdout;
const pre = (cwd, session, extra = {}) => run({ hook_event_name: "PreToolUse", tool_name: "Grep", tool_input: {}, cwd, session_id: session, ...extra });
const indexed = (dir) => existsSync(join(dir, ".codegraph", "codegraph.db"));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "ignore" });

const repo = (name) => {
	const dir = join(T, name);
	mkdirSync(dir);
	writeFileSync(join(dir, "a.ts"), "export const a = () => 1;\n");
	git(dir, "init", "-q");
	git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "x", "--allow-empty");
	git(dir, "add", ".");
	git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a");
	return dir;
};
const main = repo("main");
const wt = join(main, ".claude", "worktrees", "wt");
git(main, "worktree", "add", "-q", wt, "-b", "wt");
const plain = join(T, "plain");
mkdirSync(plain);
const s = `test-${Date.now()}`;

try {
	assert.match(pre(main, s), /Built a CodeGraph index/, "unindexed repo gets indexed on first search");
	assert.ok(indexed(main));
	assert.match(pre(main, s), /Query it first/, "indexed repo blocks search before a CodeGraph call");
	run({ hook_event_name: "PostToolUse", tool_name: "mcp__codegraph__codegraph_explore", tool_input: {}, cwd: main, session_id: s });
	assert.equal(pre(main, s), "", "search unlocked after a CodeGraph call");
	assert.match(pre(wt, s), /Built a CodeGraph index for .*wt/, "nested worktree gets its own index, not the parent's");
	assert.ok(indexed(wt));
	assert.equal(pre(plain, s), "", "non-git dir untouched");
	assert.ok(!indexed(plain));
	assert.equal(run({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm ls | grep x" }, cwd: main, session_id: `${s}b` }), "");
	assert.match(run({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rg foo" }, cwd: main, session_id: `${s}b` }), /Query it first/);

	const wt2 = join(main, ".claude", "worktrees", "wt2");
	git(main, "worktree", "add", "-q", wt2, "-b", "wt2");
	const explore = { hook_event_name: "PreToolUse", tool_name: "mcp__codegraph__codegraph_explore", tool_input: { projectPath: wt2, query: "a" } };
	assert.equal(run({ ...explore, cwd: main, session_id: s }), "", "CodeGraph query is never blocked");
	assert.ok(indexed(wt2), "query on an unindexed mid-session worktree indexes it first");
	assert.equal(run({ hook_event_name: "SessionStart", cwd: main, session_id: s }), "", "indexed repo: SessionStart does nothing");

	const r2 = repo("r2");
	assert.match(run({ hook_event_name: "SessionStart", cwd: r2, session_id: s }), /building in the background/);
	for (let i = 0; i < 60 && !indexed(r2); i++) await new Promise((r) => setTimeout(r, 500));
	assert.ok(indexed(r2), "SessionStart background index finished");
	console.log("ok 16 checks");
} finally {
	// codegraph.db appears when init starts; the detached SessionStart init can hold files for a while after
	for (let i = 0; ; i++) {
		try {
			rmSync(T, { recursive: true, force: true });
			break;
		} catch (e) {
			if (i >= 120) throw e;
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	rmSync(join(tmpdir(), "claude-codegraph-first", `${s}-main`), { force: true });
}
