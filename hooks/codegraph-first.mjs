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
import { findUp } from "./findUp.mjs";
import { preToolUseDecision } from "./preToolUseDecision.mjs";

const SEARCH_CMD = /^\s*(rg|grep|egrep|fd|find|git\s+grep)\s/;
const CODEGRAPH_CMD = /^\s*codegraph(\.cmd)?\s/;
const CLI = join(dirname(process.execPath), "node_modules", "@colbymchenry", "codegraph", "npm-shim.js");
const DB = join(".codegraph", "codegraph.db"); // ~/.codegraph is the global config dir, not an index

const codegraph = (...args) => [process.execPath, [CLI, ...args], { stdio: "ignore", windowsHide: true }];
const howTo = (root) => `codegraph_explore (projectPath "${root}") or \`codegraph explore "<symbols or question>"\``;

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
const { hook_event_name: event, tool_name: tool, tool_input: args = {}, cwd, session_id, agent_id } = JSON.parse(raw);

const flagDir = join(tmpdir(), "claude-codegraph-first");
const flagFile = join(flagDir, `${session_id}-${agent_id ?? "main"}`);

if (event === "SessionStart") {
	const gitRoot = findUp(resolve(cwd), ".git");
	if (!gitRoot || existsSync(join(gitRoot, DB)) || !existsSync(CLI)) process.exit(0);

	const [bin, cliArgs, spawnOpts] = codegraph("init", "-y", "--local-only", gitRoot);
	spawn(bin, cliArgs, { ...spawnOpts, detached: true }).unref();

	const additionalContext = `CodeGraph index for ${gitRoot} is building in the background (seconds). Use ${howTo(gitRoot)}.`;
	console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } }));
	process.exit(0);
}

const command = args.command ?? "";
const isQuery = tool.startsWith("mcp__codegraph__") || (tool === "Bash" && CODEGRAPH_CMD.test(command));

if (event === "PostToolUse") {
	if (isQuery) {
		mkdirSync(flagDir, { recursive: true });
		writeFileSync(flagFile, "");
	}
	process.exit(0);
}

if (tool === "Bash" && !isQuery && !SEARCH_CMD.test(command)) process.exit(0);

const target = resolve(cwd, args.projectPath ?? args.path ?? ".");
const gitRoot = findUp(target, ".git");

if (gitRoot && !existsSync(join(gitRoot, DB))) {
	const isBuilt = existsSync(CLI) && spawnSync(...codegraph("init", "-y", "--local-only", gitRoot)).status === 0;
	if (isBuilt && !isQuery) {
		const reason = `Built a CodeGraph index for ${gitRoot} just now. Query it first: ${howTo(gitRoot)}.`;
		preToolUseDecision("deny", reason);
	}
	process.exit(0); // queries run against the new index; failed builds fail open
}

if (isQuery) process.exit(0);

const indexRoot = gitRoot ?? findUp(target, DB);
if (!indexRoot || existsSync(flagFile)) process.exit(0);

const reason = `CodeGraph index at ${indexRoot}. Query it first: ${howTo(indexRoot)}. Grep/Glob unlock for the rest of the session after one CodeGraph call.`;
preToolUseDecision("deny", reason);
