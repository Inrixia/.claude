// CodeGraph hooks, one file for every event:
// - SessionStart: index the session's git repo/worktree in the background. Existing indexes need nothing:
//   the codegraph MCP daemon's file watcher keeps them fresh (and owns the single writer lock).
// - PreToolUse(codegraph MCP or CLI): unindexed git repo -> index it, then let the query run. Catches
//   worktrees created mid-session however they were made.
// - PreToolUse(Grep|Glob|Bash search): unindexed git repo -> index it now; indexed repo -> block search
//   until CodeGraph has been queried once in this session (per agent).
// - PostToolUse(codegraph MCP or CLI): record that CodeGraph was queried, unlocking search.
// The index must sit at the git root itself: worktrees nested in a repo (.claude/worktrees/*) would
// otherwise resolve to the parent repo's index, which describes a different branch.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const SEARCH_CMD = /^\s*(rg|grep|egrep|fd|find|git\s+grep)\s/;
const CODEGRAPH_CMD = /^\s*codegraph(\.cmd)?\s/;
const CLI = join(dirname(process.execPath), "node_modules", "@colbymchenry", "codegraph", "npm-shim.js");
const DB = join(".codegraph", "codegraph.db"); // ~/.codegraph is the global config dir, not an index

const findUp = (dir, marker) => {
	for (;;) {
		if (existsSync(join(dir, marker))) return dir;
		if (dirname(dir) === dir) return null;
		dir = dirname(dir);
	}
};
const codegraph = (...args) => [process.execPath, [CLI, ...args], { stdio: "ignore", windowsHide: true }];
const deny = (reason) =>
	console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
const howTo = (root) => `codegraph_explore (projectPath "${root}") or \`codegraph explore "<symbols or question>"\``;

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
const { hook_event_name: event, tool_name: tool, tool_input: args = {}, cwd, session_id, agent_id } = JSON.parse(raw);

const flagDir = join(tmpdir(), "claude-codegraph-first");
const flag = join(flagDir, `${session_id}-${agent_id ?? "main"}`);

if (event === "SessionStart") {
	const git = findUp(resolve(cwd), ".git");
	if (!git || existsSync(join(git, DB)) || !existsSync(CLI)) process.exit(0);
	const [cmd, cliArgs, opts] = codegraph("init", "-y", "--local-only", git);
	spawn(cmd, cliArgs, { ...opts, detached: true }).unref();
	console.log(
		JSON.stringify({
			hookSpecificOutput: {
				hookEventName: "SessionStart",
				additionalContext: `CodeGraph index for ${git} is building in the background (seconds). Use ${howTo(git)}.`,
			},
		}),
	);
	process.exit(0);
}

if (event === "PostToolUse") {
	if (tool.startsWith("mcp__codegraph__") || (tool === "Bash" && CODEGRAPH_CMD.test(args.command ?? ""))) {
		mkdirSync(flagDir, { recursive: true });
		writeFileSync(flag, "");
	}
	process.exit(0);
}

const command = args.command ?? "";
const query = tool.startsWith("mcp__codegraph__") || (tool === "Bash" && CODEGRAPH_CMD.test(command));
if (tool === "Bash" && !query && !SEARCH_CMD.test(command)) process.exit(0);

const target = resolve(cwd, args.projectPath ?? args.path ?? ".");
const git = findUp(target, ".git");
if (git && !existsSync(join(git, DB))) {
	const built = existsSync(CLI) && spawnSync(...codegraph("init", "-y", "--local-only", git)).status === 0;
	if (built && !query) deny(`Built a CodeGraph index for ${git} just now. Query it first: ${howTo(git)}.`);
	process.exit(0); // queries run against the new index; failed builds fail open
}
if (query) process.exit(0);
const root = git ?? findUp(target, DB);
if (!root || existsSync(flag)) process.exit(0);
deny(`CodeGraph index at ${root}. Query it first: ${howTo(root)}. Grep/Glob unlock for the rest of the session after one CodeGraph call.`);
