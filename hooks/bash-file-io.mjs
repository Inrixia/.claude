// PreToolUse(Bash) guard: deny shell commands that read or edit files (cat/head/tail/sed/perl -i,
// echo > file, inline python/node file I/O, PowerShell file cmdlets). Native file tools keep file
// state tracked, respect Read deny rules, and produce reviewable diffs. Bulk edits stay allowed.
import { readHookInput } from "./hookIo.mjs";
import { preToolUseDecision } from "./preToolUseDecision.mjs";
import { HEREDOC } from "./shellCommands.mjs";

const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;
const ORCA_CMD = /^\s*(orca|orca\.exe|orca\.cmd|orca-dev)\b/i;
const INLINE_CODE = /(^|[\s;&|(])(python3?|py|node|deno|bun|ruby)(\.exe)?(?=\s)[^\n|;&]*?\s(-[ce]\s|-\s*<<|<<)/;
const FILE_IO =
	/\bopen\s*\(|\.(write_text|read_text|write_bytes|read_bytes)\s*\(|(read|write|append)FileSync|fs\.(promises\.)?(read|write|append)File|\bfileinput\b/;
const REDIRECT_OUT = /(^|[^0-9&>])>>?\s*(?!&|\/dev\/null|\$null)\S/i;
const OUTPUT_REDIRECT = /\d*>>?\s*\S+/g;
const HEREDOC_MARKER = /<<\S*/g;
const DIGITS_ONLY = /^\d+$/;
const WHITESPACE_RUN = /\s+/;
const HAS_GLOB = /[*?]/;
const BULK_PATTERN = /[*?]|\$\(|`/;
const COMMAND_SEPARATORS = /&&|\|\||[;\n]/;
const ENV_PREFIX = /^(\w+=\S*\s+)+/;
const DIR_PREFIX = /^.*[\\/]/;
const CMD_SUFFIX = /\.(exe|cmd|ps1)$/i;
const SHORT_IN_PLACE_FLAG = /^-[a-zA-Z]*i/;
const SHORT_SCRIPT_FLAG = /^-[a-zA-Z]*[ef]$/;

const READ_OR_REDIRECT_CMDS = new Set(["cat", "nl", "less", "more", "type", "gc", "get-content"]);
const READ_ONLY_CMDS = new Set(["head", "tail"]);
const WRITE_REDIRECT_CMDS = new Set(["echo", "printf", "write-output"]);
const PS_FILE_WRITERS = new Set(["set-content", "sc", "out-file"]);

const HINTS = {
	claude: {
		read: "Use the Read tool (offset/limit for large files; find line numbers with `rg -n`). JSON: `jq <filter> <file>`.",
		edit: "Use the Edit tool. Multi-file bulk replace: `sg run -p <pat> -r <rewrite> -U` or a glob/xargs.",
		write: "Use the Write tool (or Edit to append).",
		inlineChange: "Edit/Write, or Write a script file and run it",
	},
	other: {
		read: "Use view_file (StartLine/EndLine for large files; locate lines with `rg -n`). JSON: `jq <filter> <file>`.",
		edit: "Use replace_file_content. Multi-file bulk replace: `sg run -p <pat> -r <rewrite> -U` or a glob/xargs.",
		write: "Use write_to_file.",
		inlineChange: "replace_file_content/write_to_file, or write a script file first and run it",
	},
};

const nonFlagArgs = (stage) => {
	const withoutRedirects = stage
		.replace(OUTPUT_REDIRECT, "") // drop output redirects and their targets
		.replace(HEREDOC_MARKER, "")
		.trim();
	const args = withoutRedirects.split(WHITESPACE_RUN).slice(1);
	return args.filter((arg) => arg && arg !== "<" && !arg.startsWith("-") && !DIGITS_ONLY.test(arg));
};

const isBulk = (stage, files) => BULK_PATTERN.test(stage) || files.length > 2;

/** Deny reason when `cmd` performs single-file shell I/O instead of native file tools, else null. */
export const checkShellFileIo = (cmd, agent = "claude") => {
	if (ORCA_CMD.test(cmd)) return null;

	const hints = agent === "claude" ? HINTS.claude : HINTS.other;
	if (INLINE_CODE.test(cmd) && FILE_IO.test(cmd)) {
		return `Inline script doing file I/O. ${hints.read} To change files: ${hints.inlineChange}.`;
	}

	const masked = cmd.replace(HEREDOC, "<<H$3").replace(QUOTED, "Q");
	for (const segment of masked.split(COMMAND_SEPARATORS)) {
		const firstPipeStage = segment.split("|")[0].trim();
		const stage = firstPipeStage.replace(ENV_PREFIX, "");
		const tokens = stage.split(WHITESPACE_RUN);
		const commandName = (tokens[0] ?? "").replace(DIR_PREFIX, "").replace(CMD_SUFFIX, "").toLowerCase();
		const args = tokens.slice(1);

		if (READ_OR_REDIRECT_CMDS.has(commandName)) {
			if (REDIRECT_OUT.test(stage)) return `Shell write to a file. ${hints.write}`;
			if (nonFlagArgs(stage).length) return `Shell file read. ${hints.read}`;
		} else if (READ_ONLY_CMDS.has(commandName)) {
			if (nonFlagArgs(stage).length) return `Shell file read. ${hints.read}`;
		} else if (WRITE_REDIRECT_CMDS.has(commandName)) {
			if (REDIRECT_OUT.test(stage)) return `Shell write to a file. ${hints.write}`;
		} else if (PS_FILE_WRITERS.has(commandName)) {
			if (!HAS_GLOB.test(stage)) return `Shell write to a file. ${hints.write}`;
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
			if (isInPlace && !isBulk(stage, files)) return `Shell in-place edit. ${hints.edit}`;
			if (!isInPlace && commandName === "sed" && files.length) return `Shell file read via sed. ${hints.read}`;
		}
	}
	return null;
};

if (import.meta.main) {
	const cmd = (await readHookInput()).tool_input?.command ?? "";
	const reason = checkShellFileIo(cmd);
	if (reason) preToolUseDecision("deny", reason);
}
