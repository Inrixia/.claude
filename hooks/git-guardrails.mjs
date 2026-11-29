// PreToolUse(Bash) guard: destructive git needs explicit user confirmation ("ask").
// Covers reset --hard, clean -f, checkout/restore of the working tree, switch --discard-changes,
// branch -D, and force push (--force-with-lease / --force-if-includes stay allowed).
// Denies (never asks) `git -c credential.*`, which would swap the bot's credentials for the user's.
// Handles `git -C <dir>` and other global options, env prefixes, compound commands, quoting and
// `sh -c "..."`. Heredoc bodies (commit messages) are ignored.
// Also imported by ~/.gemini/config/plugins/claude-parity/hooks/pre-tool.mjs.
import { preToolUseDecision } from "./preToolUseDecision.mjs";
import { invocations } from "./shellCommands.mjs";

const GIT_BIN = /(^|[\\/])git(\.exe)?$/i;
const SHORT_FLAG_CLUSTER = /^-[a-zA-Z]+$/;
const CREDENTIAL_CONFIG = /^credential\./i;
// Global options that take a separate value: `git -C dir`, `git -c k=v`, `git --git-dir dir`.
const GLOBAL_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);
const ALL_TREE_PATHS = new Set([".", ":/", "*", ":(top)"]);
const PERSONAL_GIT_DENY =
	"git -c credential.* swaps the bot's credentials for the user's. Agents never act as the user's account: stop and report the missing bot permission.";

const hasOption = (flags, long, short) =>
	flags.some((arg) => (long && arg === long) || (short && SHORT_FLAG_CLUSTER.test(arg) && arg.includes(short)));
const touchesAll = (paths) => paths.some((path) => ALL_TREE_PATHS.has(path));

const parseGitArgs = (args) => {
	const configEntries = [];
	let index = 0;

	while (index < args.length && args[index].startsWith("-")) {
		const arg = args[index];
		if (arg === "-c" || arg === "--config-env") {
			if (args[index + 1] !== undefined) configEntries.push(args[index + 1]);
			index += 2;
		} else if (arg.startsWith("-c")) {
			configEntries.push(arg.slice(2));
			index += 1;
		} else if (arg.startsWith("--config-env=")) {
			configEntries.push(arg.slice("--config-env=".length));
			index += 1;
		} else if (GLOBAL_WITH_VALUE.has(arg)) {
			index += 2;
		} else {
			index += 1;
		}
	}

	const subcommand = args[index];
	const flags = [];
	const paths = [];
	let afterSeparator = false;

	for (const arg of args.slice(index + 1)) {
		if (!afterSeparator && arg === "--") {
			afterSeparator = true;
		} else if (!afterSeparator && arg.startsWith("-")) {
			flags.push(arg);
		} else {
			paths.push(arg);
		}
	}

	return { configEntries, subcommand, flags, paths };
};

const DESTRUCTIVE_GIT = {
	reset: (flags) => (hasOption(flags, "--hard") ? "git reset --hard discards uncommitted changes" : null),
	clean: (flags) =>
		hasOption(flags, "--force", "f") && !hasOption(flags, "--dry-run", "n")
			? "git clean -f deletes untracked files"
			: null,
	checkout: (flags, paths) => {
		if (hasOption(flags, "--force", "f")) return "git checkout --force discards local changes";
		return touchesAll(paths) ? "git checkout . discards working tree changes" : null;
	},
	restore: (flags, paths) => {
		const isStaged = hasOption(flags, "--staged", "S");
		const isWorktree = hasOption(flags, "--worktree", "W");
		if (isStaged && !isWorktree) return null; // only unstages
		return touchesAll(paths) ? "git restore . discards working tree changes" : null;
	},
	switch: (flags) => {
		const discards = hasOption(flags, "--discard-changes") || hasOption(flags, "--force", "f");
		return discards ? "git switch --discard-changes discards local changes" : null;
	},
	branch: (flags) => {
		const isDelete = hasOption(flags, "--delete", "d") || hasOption(flags, null, "D");
		const isForce = hasOption(flags, "--force", "f") || hasOption(flags, null, "D");
		return isDelete && isForce ? "git branch -D force-deletes a branch" : null;
	},
	push: (flags, paths) => {
		const isForce = hasOption(flags, "--force", "f") || paths.some((arg) => arg.startsWith("+") && arg.length > 1);
		return isForce ? "git push --force rewrites remote history (use --force-with-lease)" : null;
	},
};

/** Return a reason string when the git invocation is destructive, else null. */
const checkGit = (args) => {
	const { subcommand, flags, paths } = parseGitArgs(args);
	return DESTRUCTIVE_GIT[subcommand]?.(flags, paths) ?? null;
};

/** True when global config entries override credential.*. */
const overridesCredentials = (configEntries) => configEntries.some((entry) => CREDENTIAL_CONFIG.test(entry));

/** True when cmd invokes `git push` (with any global options or compound commands, ignoring heredocs/strings). */
export const hasGitPush = (cmd) =>
	invocations(cmd, GIT_BIN).some(({ args }) => parseGitArgs(args).subcommand === "push");

/** Deny reason when cmd swaps the bot's git credentials for the user's, else null. */
export const checkPersonalGit = (cmd) => {
	for (const { args } of invocations(cmd, GIT_BIN)) {
		if (overridesCredentials(parseGitArgs(args).configEntries)) return PERSONAL_GIT_DENY;
	}
	return null;
};

export const check = (cmd) => {
	for (const { args } of invocations(cmd, GIT_BIN)) {
		const reason = checkGit(args);
		if (reason) {
			return `${reason}. Destructive git needs an explicit user request; prefer stash, a new branch, or --force-with-lease.`;
		}
	}
	return null;
};

if (import.meta.main) {
	let raw = "";
	for await (const chunk of process.stdin) raw += chunk;
	const cmd = JSON.parse(raw).tool_input?.command ?? "";

	const denied = checkPersonalGit(cmd);
	const reason = denied ?? check(cmd);
	if (reason) preToolUseDecision(denied ? "deny" : "ask", reason);
}
