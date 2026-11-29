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
import { readHookInput, safeId } from "./hookIo.mjs";
import { preToolUseDecision } from "./preToolUseDecision.mjs";
import { HEREDOC, invocations } from "./shellCommands.mjs";

export const CODEGRAPH_CLI = join(dirname(process.execPath), "node_modules", "@colbymchenry", "codegraph", "npm-shim.js");
export const CODEGRAPH_DB = join(".codegraph", "codegraph.db"); // ~/.codegraph is the global config dir, not an index

const CODEGRAPH_BIN = /(^|[\\/])codegraph(\.(cmd|exe))?$/i;
const SEARCH_BIN = /(^|[\\/])(rg|grep|egrep|fd|find|select-string)(\.(cmd|exe))?$/i;
const GIT_BIN = /(^|[\\/])git(\.(cmd|exe))?$/i;
const GIT_GLOBAL_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);

const codegraph = (...args) => [process.execPath, [CODEGRAPH_CLI, ...args], { stdio: "ignore", windowsHide: true }];
const howTo = (root) => `codegraph_explore (projectPath "${root}") or \`codegraph explore "<symbols or question>"\``;

/** Keep only the first command of each pipeline so piped filters like `npm ls | grep x` are not treated as searches. */
const pipelineHeads = (cmd) => {
	const source = cmd.replace(HEREDOC, "<<$2$3");
	let out = "";
	let quote = "";
	let inPipeTail = false;

	for (let i = 0; i < source.length; i++) {
		const char = source[i];
		const next = source[i + 1];

		if (quote) {
			if (!inPipeTail) out += char;
			if (char === "\\" && quote === '"' && i + 1 < source.length) {
				if (!inPipeTail) out += source[++i];
				else i++;
			} else if (char === quote) {
				quote = "";
			}
		} else if (char === "'" || char === '"') {
			quote = char;
			if (!inPipeTail) out += char;
		} else if ((char === "&" && next === "&") || (char === "|" && next === "|")) {
			inPipeTail = false;
			out += char + next;
			i++;
		} else if (char === ";" || char === "\n") {
			inPipeTail = false;
			out += char;
		} else if (char === "|") {
			inPipeTail = true;
		} else if (!inPipeTail) {
			out += char;
		}
	}

	return out;
};

const isGitGrep = (args) => {
	let index = 0;
	while (index < args.length && args[index].startsWith("-")) {
		index += GIT_GLOBAL_WITH_VALUE.has(args[index]) ? 2 : 1;
	}
	return args[index] === "grep";
};

/** True when any simple command in `cmd` invokes the `codegraph` CLI. */
export const isCodegraphCommand = (cmd) => invocations(cmd, CODEGRAPH_BIN).length > 0;

/** True when any pipeline-head command in `cmd` invokes a file/content search tool. */
export const isSearchCommand = (cmd) => {
	const heads = pipelineHeads(cmd);
	if (invocations(heads, SEARCH_BIN).length > 0) return true;
	return invocations(heads, GIT_BIN).some(({ args }) => isGitGrep(args));
};

/** Start detached CodeGraph indexing for an unindexed git repo; returns gitRoot when spawned, else null. */
export const startBackgroundIndex = (dir) => {
	const gitRoot = findUp(resolve(dir), ".git");
	if (!gitRoot || existsSync(join(gitRoot, CODEGRAPH_DB)) || !existsSync(CODEGRAPH_CLI)) return null;

	const [bin, cliArgs, spawnOpts] = codegraph("init", "-y", "--local-only", gitRoot);
	spawn(bin, cliArgs, { ...spawnOpts, detached: true }).unref();
	return gitRoot;
};

/** Synchronously index an unindexed git repo; returns `{ gitRoot, built }`. */
export const ensureIndexed = (dir) => {
	const gitRoot = findUp(resolve(dir), ".git");
	if (!gitRoot || existsSync(join(gitRoot, CODEGRAPH_DB))) return { gitRoot, built: false };

	const built = existsSync(CODEGRAPH_CLI) && spawnSync(...codegraph("init", "-y", "--local-only", gitRoot)).status === 0;
	return { gitRoot, built };
};

export const searchGateReason = (root, unlockHint = "Grep/Glob") =>
	`CodeGraph index at ${root}. Query it first: ${howTo(root)}. ${unlockHint} unlock for the rest of the session after one CodeGraph call.`;

if (import.meta.main) {
	const { hook_event_name: event, tool_name: tool = "", tool_input: args = {}, cwd = process.cwd(), session_id, agent_id } =
		await readHookInput();

	const flagDir = join(tmpdir(), "claude-codegraph-first");
	const flagFile = join(flagDir, safeId(`${session_id}-${agent_id ?? "main"}`));

	if (event === "SessionStart") {
		const gitRoot = startBackgroundIndex(cwd);
		if (gitRoot) {
			const additionalContext = `CodeGraph index for ${gitRoot} is building in the background (seconds). Use ${howTo(gitRoot)}.`;
			console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } }));
		}
		process.exit(0);
	}

	const command = args.command ?? "";
	const isQuery = tool.startsWith("mcp__codegraph__") || (tool === "Bash" && isCodegraphCommand(command));

	if (event === "PostToolUse") {
		if (isQuery) {
			mkdirSync(flagDir, { recursive: true });
			writeFileSync(flagFile, "");
		}
		process.exit(0);
	}

	if (tool === "Bash" && !isQuery && !isSearchCommand(command)) process.exit(0);

	const target = resolve(cwd, args.projectPath ?? args.path ?? ".");
	const { gitRoot, built } = ensureIndexed(target);

	if (built && !isQuery) {
		const reason = `Built a CodeGraph index for ${gitRoot} just now. Query it first: ${howTo(gitRoot)}.`;
		preToolUseDecision("deny", reason);
	}
	if (built || (gitRoot && !existsSync(join(gitRoot, CODEGRAPH_DB))) || isQuery) process.exit(0);

	const indexRoot = gitRoot ?? findUp(target, CODEGRAPH_DB);
	if (!indexRoot || existsSync(flagFile)) process.exit(0);

	preToolUseDecision("deny", searchGateReason(indexRoot));
}
