// PreToolUse(Bash) guard: deny shell commands that read or edit files (cat/head/tail/sed/perl -i,
// echo > file, inline python/node file I/O). Read/Edit/Write keep file state tracked, respect
// Read deny rules, and produce reviewable diffs. Multi-file bulk edits (globs, xargs) stay allowed.
import { pathToFileURL } from "node:url";
import { preToolUseDecision } from "./preToolUseDecision.mjs";

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g;
const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;
const INLINE_CODE = /(^|[\s;&|(])(python3?|py|node|deno|bun|ruby)(\.exe)?(?=\s)[^\n|;&]*?\s(-[ce]\s|-\s*<<|<<)/;
const FILE_IO =
	/\bopen\s*\(|\.(write_text|read_text|write_bytes|read_bytes)\s*\(|(read|write|append)FileSync|fs\.(promises\.)?(read|write|append)File|\bfileinput\b/;
const REDIRECT_OUT = /(^|[^0-9&>])>>?\s*(?!&|\/dev\/null)\S/;
const OUTPUT_REDIRECT = /\d*>>?\s*\S+/g;
const HEREDOC_MARKER = /<<\S*/g;
const DIGITS_ONLY = /^\d+$/;
const WHITESPACE_RUN = /\s+/;
const BULK_PATTERN = /[*?]|\$\(|`/;
const COMMAND_SEPARATORS = /&&|\|\||[;\n]/;
const ENV_PREFIX = /^(\w+=\S*\s+)+/;
const DIR_PREFIX = /^.*[\\/]/;
const EXE_SUFFIX = /\.exe$/;
const SHORT_IN_PLACE_FLAG = /^-[a-zA-Z]*i/;
const SHORT_SCRIPT_FLAG = /^-[a-zA-Z]*[ef]$/;

const READ_OR_REDIRECT_CMDS = new Set(["cat", "nl", "less", "more"]);
const READ_ONLY_CMDS = new Set(["head", "tail"]);
const WRITE_REDIRECT_CMDS = new Set(["echo", "printf"]);

const READ = "Use the Read tool (offset/limit for large files; find line numbers with `rg -n`). JSON: `jq <filter> <file>`.";
const EDIT = "Use the Edit tool. Multi-file bulk replace: `sg run -p <pat> -r <rewrite> -U` or a glob/xargs.";
const WRITE = "Use the Write tool (or Edit to append).";

const nonFlagArgs = (stage) => {
	const withoutRedirects = stage
		.replace(OUTPUT_REDIRECT, "") // drop output redirects and their targets
		.replace(HEREDOC_MARKER, "")
		.trim();
	const args = withoutRedirects.split(WHITESPACE_RUN).slice(1);
	return args.filter((arg) => arg && arg !== "<" && !arg.startsWith("-") && !DIGITS_ONLY.test(arg));
};

const isBulk = (stage, files) => BULK_PATTERN.test(stage) || files.length > 2;

export const check = (cmd) => {
	if (INLINE_CODE.test(cmd) && FILE_IO.test(cmd)) {
		return `Inline script doing file I/O. ${READ} To change files: Edit/Write, or Write a script file and run it.`;
	}

	const masked = cmd.replace(HEREDOC, "<<H$3").replace(QUOTED, "Q");
	for (const segment of masked.split(COMMAND_SEPARATORS)) {
		const firstPipeStage = segment.split("|")[0].trim();
		const stage = firstPipeStage.replace(ENV_PREFIX, "");
		const tokens = stage.split(WHITESPACE_RUN);
		const commandName = (tokens[0] ?? "").replace(DIR_PREFIX, "").replace(EXE_SUFFIX, "");
		const args = tokens.slice(1);

		if (READ_OR_REDIRECT_CMDS.has(commandName)) {
			if (REDIRECT_OUT.test(stage)) return `Shell write to a file. ${WRITE}`;
			if (nonFlagArgs(stage).length) return `Shell file read. ${READ}`;
		} else if (READ_ONLY_CMDS.has(commandName)) {
			if (nonFlagArgs(stage).length) return `Shell file read. ${READ}`;
		} else if (WRITE_REDIRECT_CMDS.has(commandName)) {
			if (REDIRECT_OUT.test(stage)) return `Shell write to a file. ${WRITE}`;
		} else if (commandName === "sed" || commandName === "perl") {
			const isInPlace = args.some((arg) => SHORT_IN_PLACE_FLAG.test(arg) || arg === "--in-place");
			let hasScript = false;
			const operands = [];

			for (let i = 0; i < args.length; i++) {
				if (SHORT_SCRIPT_FLAG.test(args[i]) || args[i] === "--expression") {
					hasScript = true;
					i++;
				} else if (!args[i].startsWith("-")) {
					operands.push(args[i]);
				}
			}

			const files = hasScript ? operands : operands.slice(1);
			if (isInPlace && !isBulk(stage, files)) return `Shell in-place edit. ${EDIT}`;
			if (!isInPlace && commandName === "sed" && files.length) return `Shell file read via sed. ${READ}`;
		}
	}
	return null;
};

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	let raw = "";
	for await (const chunk of process.stdin) raw += chunk;

	const reason = check(JSON.parse(raw).tool_input?.command ?? "");
	if (reason) preToolUseDecision("deny", reason);
}
