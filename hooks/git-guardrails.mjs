// PreToolUse(Bash) guard: destructive git needs explicit user confirmation ("ask").
// Covers reset --hard, clean -f, checkout/restore of the working tree, switch --discard-changes,
// branch -D, and force push (--force-with-lease / --force-if-includes stay allowed).
// Denies (never asks) `git -c credential.*`, which would swap the bot's credentials for the user's.
// Handles `git -C <dir>` and other global options, env prefixes, compound commands, quoting and
// `sh -c "..."`. Heredoc bodies (commit messages) are ignored.
// Also imported by hooks/agent-gh-token.mjs (commands) and ~/.gemini/config/plugins/claude-parity/hooks/pre-tool.mjs.
import { preToolUseDecision } from "./preToolUseDecision.mjs";

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g;
const WHITESPACE = /\s/;
const GIT_BIN = /(^|[\\/])git(\.exe)?$/i;
const SHELL_BIN = /(^|[\\/])(ba|z|da)?sh(\.exe)?$/i;
const SHORT_FLAG_CLUSTER = /^-[a-zA-Z]+$/;
const SEPARATORS = new Set([";", "&", "|", "\n", "(", ")", "`"]);
// Global options that take a separate value: `git -C dir`, `git -c k=v`, `git --git-dir dir`.
const GLOBAL_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);
const ALL_TREE_PATHS = new Set([".", ":/", "*", ":(top)"]);
const PERSONAL_GIT_DENY =
	"git -c credential.* swaps the bot's credentials for the user's. Agents never act as the user's account: stop and report the missing bot permission.";

/** Split a shell command into simple-command word lists, honoring quotes and escapes. */
export function commands(cmd) {
	const parsed = [];
	let words = [];
	let word = "";
	let inWord = false;
	let quote = "";

	const endWord = () => {
		if (inWord) words.push(word);
		word = "";
		inWord = false;
	};
	const endCommand = () => {
		endWord();
		if (words.length) parsed.push(words);
		words = [];
	};

	const source = cmd.replace(HEREDOC, "<<$2$3");
	for (let i = 0; i < source.length; i++) {
		const char = source[i];
		if (quote) {
			if (char === quote) quote = "";
			else if (char === "\\" && quote === '"' && i + 1 < source.length) word += source[++i];
			else word += char;
		} else if (char === "'" || char === '"') {
			quote = char;
			inWord = true;
		} else if (char === "\\" && i + 1 < source.length) {
			const next = source[++i];
			if (next !== "\n") {
				word += next;
				inWord = true;
			}
		} else if (SEPARATORS.has(char)) {
			endCommand();
		} else if (WHITESPACE.test(char)) {
			endWord();
		} else {
			word += char;
			inWord = true;
		}
	}

	endCommand();
	return parsed;
}

const isGit = (word) => GIT_BIN.test(word);
const isShell = (word) => SHELL_BIN.test(word);
// Short-flag cluster containing a letter, e.g. `-fd` has `f`.
const shortHas = (arg, letter) => SHORT_FLAG_CLUSTER.test(arg) && arg.includes(letter);
const touchesAll = (paths) => paths.some((path) => ALL_TREE_PATHS.has(path));

/** Return a reason string when the git invocation is destructive, else null. */
function checkGit(args) {
	let subcommandIndex = 0;
	while (subcommandIndex < args.length && args[subcommandIndex].startsWith("-")) {
		subcommandIndex += GLOBAL_WITH_VALUE.has(args[subcommandIndex]) ? 2 : 1;
	}

	const subcommand = args[subcommandIndex];
	const rest = args.slice(subcommandIndex + 1);
	const dashIndex = rest.indexOf("--");
	const afterDashes = dashIndex !== -1 ? rest.slice(dashIndex + 1) : [];
	const hasFlag = (...flags) => rest.some((arg) => flags.includes(arg));

	switch (subcommand) {
		case "reset":
			return hasFlag("--hard") ? "git reset --hard discards uncommitted changes" : null;
		case "clean": {
			const isForce = rest.some((arg) => arg === "--force" || shortHas(arg, "f"));
			const isDryRun = rest.some((arg) => arg === "--dry-run" || shortHas(arg, "n"));
			return isForce && !isDryRun ? "git clean -f deletes untracked files" : null;
		}
		case "checkout": {
			const isForce = rest.some((arg) => arg === "--force" || shortHas(arg, "f"));
			if (isForce) return "git checkout --force discards local changes";
			return touchesAll(rest) || touchesAll(afterDashes) ? "git checkout . discards working tree changes" : null;
		}
		case "restore": {
			const isStaged = hasFlag("--staged", "-S") || rest.some((arg) => shortHas(arg, "S"));
			const isWorktree = hasFlag("--worktree", "-W") || rest.some((arg) => shortHas(arg, "W"));
			if (isStaged && !isWorktree) return null; // only unstages
			return touchesAll(rest) ? "git restore . discards working tree changes" : null;
		}
		case "switch": {
			const discards = hasFlag("--discard-changes", "--force", "-f");
			return discards ? "git switch --discard-changes discards local changes" : null;
		}
		case "branch": {
			const isDelete = rest.some((arg) => arg === "--delete" || shortHas(arg, "d") || shortHas(arg, "D"));
			const isForce = rest.some((arg) => arg === "--force" || shortHas(arg, "D") || shortHas(arg, "f"));
			return isDelete && isForce ? "git branch -D force-deletes a branch" : null;
		}
		case "push": {
			const isForce = rest.some((arg) => arg === "--force" || shortHas(arg, "f") || (arg.startsWith("+") && arg.length > 1));
			return isForce ? "git push --force rewrites remote history (use --force-with-lease)" : null;
		}
		default:
			return null;
	}
}

/** Run checkArgs on the args of each git invocation in cmd (including inside `sh -c`); return its first non-null result. */
function eachGit(cmd, checkArgs) {
	for (const words of commands(cmd)) {
		for (let i = 0; i < words.length; i++) {
			if (isShell(words[i]) && words[i + 1] === "-c" && words[i + 2]) {
				const inner = eachGit(words[i + 2], checkArgs);
				if (inner) return inner;
			}
			if (isGit(words[i])) {
				const result = checkArgs(words.slice(i + 1));
				if (result) return result;
				break;
			}
		}
	}
	return null;
}

/** True when the global options set credential.* (`-c credential.x=`, `-ccredential.x=`, `--config-env credential.x=ENV`). */
function overridesCredentials(args) {
	for (let i = 0; i < args.length && args[i].startsWith("-"); i += GLOBAL_WITH_VALUE.has(args[i]) ? 2 : 1) {
		const arg = args[i];
		let configEntry = "";
		if (arg === "-c" || arg === "--config-env") configEntry = args[i + 1] ?? "";
		else if (arg.startsWith("-c")) configEntry = arg.slice(2);

		if (configEntry.startsWith("credential.")) return true;
	}
	return false;
}

/** Deny reason when cmd swaps the bot's git credentials for the user's, else null. */
export function checkPersonalGit(cmd) {
	return eachGit(cmd, (args) => (overridesCredentials(args) ? PERSONAL_GIT_DENY : null));
}

export function check(cmd) {
	return eachGit(cmd, (args) => {
		const reason = checkGit(args);
		if (!reason) return null;
		return `${reason}. Destructive git needs an explicit user request; prefer stash, a new branch, or --force-with-lease.`;
	});
}

if (import.meta.main) {
	let raw = "";
	for await (const chunk of process.stdin) raw += chunk;
	const cmd = JSON.parse(raw).tool_input?.command ?? "";

	const denied = checkPersonalGit(cmd);
	const reason = denied ?? check(cmd);
	if (reason) preToolUseDecision(denied ? "deny" : "ask", reason);
}
