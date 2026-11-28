// PreToolUse(Bash) guard: destructive git needs explicit user confirmation ("ask").
// Covers reset --hard, clean -f, checkout/restore of the working tree, switch --discard-changes,
// branch -D, and force push (--force-with-lease / --force-if-includes stay allowed).
// Denies (never asks) `git -c credential.*`, which would swap the bot's credentials for the user's.
// Handles `git -C <dir>` and other global options, env prefixes, compound commands, quoting and
// `sh -c "..."`. Heredoc bodies (commit messages) are ignored.
// Also imported by hooks/agent-gh-token.mjs (commands) and ~/.gemini/config/plugins/claude-parity/hooks/pre-tool.mjs.
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g;
const SEPARATORS = new Set([";", "&", "|", "\n", "(", ")", "`"]);
// Global options that take a separate value: `git -C dir`, `git -c k=v`, `git --git-dir dir`.
const GLOBAL_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);

/** Split a shell command into simple-command word lists, honoring quotes and escapes. */
export function commands(cmd) {
	const out = [];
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
		if (words.length) out.push(words);
		words = [];
	};
	const src = cmd.replace(HEREDOC, "<<$2$3");
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (quote) {
			if (ch === quote) quote = "";
			else if (ch === "\\" && quote === '"' && i + 1 < src.length) word += src[++i];
			else word += ch;
		} else if (ch === "'" || ch === '"') {
			quote = ch;
			inWord = true;
		} else if (ch === "\\" && i + 1 < src.length) {
			const next = src[++i];
			if (next !== "\n") {
				word += next;
				inWord = true;
			}
		} else if (SEPARATORS.has(ch)) endCommand();
		else if (/\s/.test(ch)) endWord();
		else {
			word += ch;
			inWord = true;
		}
	}
	endCommand();
	return out;
}

const isGit = (w) => /(^|[\\/])git(\.exe)?$/i.test(w);
const isShell = (w) => /(^|[\\/])(ba|z|da)?sh(\.exe)?$/i.test(w);
// Short-flag cluster containing a letter, e.g. `-fd` has `f`.
const shortHas = (a, letter) => /^-[a-zA-Z]+$/.test(a) && a.includes(letter);
const touchesAll = (paths) => paths.some((p) => p === "." || p === ":/" || p === "*" || p === ":(top)");

/** Return a reason string when the git invocation is destructive, else null. */
function checkGit(args) {
	let i = 0;
	while (i < args.length && args[i].startsWith("-")) i += GLOBAL_WITH_VALUE.has(args[i]) ? 2 : 1;
	const sub = args[i];
	const rest = args.slice(i + 1);
	const afterDashes = rest.includes("--") ? rest.slice(rest.indexOf("--") + 1) : [];
	const has = (...flags) => rest.some((a) => flags.includes(a));

	switch (sub) {
		case "reset":
			return has("--hard") ? "git reset --hard discards uncommitted changes" : null;
		case "clean": {
			const force = rest.some((a) => a === "--force" || shortHas(a, "f"));
			const dryRun = rest.some((a) => a === "--dry-run" || shortHas(a, "n"));
			return force && !dryRun ? "git clean -f deletes untracked files" : null;
		}
		case "checkout":
			if (rest.some((a) => a === "--force" || shortHas(a, "f"))) return "git checkout --force discards local changes";
			return touchesAll(rest) || touchesAll(afterDashes) ? "git checkout . discards working tree changes" : null;
		case "restore": {
			const staged = has("--staged", "-S") || rest.some((a) => shortHas(a, "S"));
			const worktree = has("--worktree", "-W") || rest.some((a) => shortHas(a, "W"));
			if (staged && !worktree) return null; // only unstages
			return touchesAll(rest) ? "git restore . discards working tree changes" : null;
		}
		case "switch":
			return has("--discard-changes", "--force", "-f") ? "git switch --discard-changes discards local changes" : null;
		case "branch": {
			const del = rest.some((a) => a === "--delete" || shortHas(a, "d") || shortHas(a, "D"));
			const force = rest.some((a) => a === "--force" || shortHas(a, "D") || shortHas(a, "f"));
			return del && force ? "git branch -D force-deletes a branch" : null;
		}
		case "push": {
			const force = rest.some((a) => a === "--force" || shortHas(a, "f") || (/^\+/.test(a) && a.length > 1));
			return force ? "git push --force rewrites remote history (use --force-with-lease)" : null;
		}
		default:
			return null;
	}
}

/** Run fn on the args of each git invocation in cmd (including inside `sh -c`); return its first non-null result. */
function eachGit(cmd, fn) {
	for (const words of commands(cmd)) {
		for (let i = 0; i < words.length; i++) {
			if (isShell(words[i]) && words[i + 1] === "-c" && words[i + 2]) {
				const inner = eachGit(words[i + 2], fn);
				if (inner) return inner;
			}
			if (isGit(words[i])) {
				const result = fn(words.slice(i + 1));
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
		const cfg =
			args[i] === "-c" || args[i] === "--config-env" ? args[i + 1] : args[i].startsWith("-c") ? args[i].slice(2) : "";
		if (cfg?.startsWith("credential.")) return true;
	}
	return false;
}

/** Deny reason when cmd swaps the bot's git credentials for the user's, else null. */
export function checkPersonalGit(cmd) {
	return eachGit(cmd, (args) =>
		overridesCredentials(args)
			? "git -c credential.* swaps the bot's credentials for the user's. Agents never act as the user's account: stop and report the missing bot permission."
			: null,
	);
}

export function check(cmd) {
	return eachGit(cmd, (args) => {
		const reason = checkGit(args);
		return reason
			? `${reason}. Destructive git needs an explicit user request; prefer stash, a new branch, or --force-with-lease.`
			: null;
	});
}

if (import.meta.main) {
	let raw = "";
	for await (const chunk of process.stdin) raw += chunk;
	const cmd = JSON.parse(raw).tool_input?.command ?? "";
	const denied = checkPersonalGit(cmd);
	const reason = denied ?? check(cmd);
	if (reason)
		console.log(
			JSON.stringify({
				hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: denied ? "deny" : "ask", permissionDecisionReason: reason },
			}),
		);
}
