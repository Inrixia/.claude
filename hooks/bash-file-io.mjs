// PreToolUse(Bash) guard: deny shell commands that read or edit files (cat/head/tail/sed/perl -i,
// echo > file, inline python/node file I/O). Read/Edit/Write keep file state tracked, respect
// Read deny rules, and produce reviewable diffs. Multi-file bulk edits (globs, xargs) stay allowed.
import { pathToFileURL } from "node:url";

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g;
const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;
const INLINE_CODE = /(^|[\s;&|(])(python3?|py|node|deno|bun|ruby)(\.exe)?(?=\s)[^\n|;&]*?\s(-[ce]\s|-\s*<<|<<)/;
const FILE_IO =
	/\bopen\s*\(|\.(write_text|read_text|write_bytes|read_bytes)\s*\(|(read|write|append)FileSync|fs\.(promises\.)?(read|write|append)File|\bfileinput\b/;
const REDIRECT_OUT = /(^|[^0-9&>])>>?\s*(?!&|\/dev\/null)\S/;

const READ = "Use the Read tool (offset/limit for large files; find line numbers with `rg -n`). JSON: `jq <filter> <file>`.";
const EDIT = "Use the Edit tool. Multi-file bulk replace: `sg run -p <pat> -r <rewrite> -U` or a glob/xargs.";
const WRITE = "Use the Write tool (or Edit to append).";

const nonFlagArgs = (stage) =>
	stage
		.replace(/\d*>>?\s*\S+/g, "") // drop output redirects and their targets
		.replace(/<<\S*/g, "")
		.trim()
		.split(/\s+/)
		.slice(1)
		.filter((a) => a && a !== "<" && !a.startsWith("-") && !/^\d+$/.test(a));

const isBulk = (stage, files) => /[*?]|\$\(|`/.test(stage) || files.length > 2;

export function check(cmd) {
	if (INLINE_CODE.test(cmd) && FILE_IO.test(cmd))
		return `Inline script doing file I/O. ${READ} To change files: Edit/Write, or Write a script file and run it.`;

	const masked = cmd.replace(HEREDOC, "<<H$3").replace(QUOTED, "Q");
	for (const segment of masked.split(/&&|\|\||[;\n]/)) {
		const stage = segment.split("|")[0].trim().replace(/^(\w+=\S*\s+)+/, "");
		const name = (stage.split(/\s+/)[0] ?? "").replace(/^.*[\\/]/, "").replace(/\.exe$/, "");
		const args = stage.split(/\s+/).slice(1);

		if (["cat", "nl", "less", "more"].includes(name)) {
			if (REDIRECT_OUT.test(stage)) return `Shell write to a file. ${WRITE}`;
			if (nonFlagArgs(stage).length) return `Shell file read. ${READ}`;
		} else if (["head", "tail"].includes(name)) {
			if (nonFlagArgs(stage).length) return `Shell file read. ${READ}`;
		} else if (["echo", "printf"].includes(name)) {
			if (REDIRECT_OUT.test(stage)) return `Shell write to a file. ${WRITE}`;
		} else if (name === "sed" || name === "perl") {
			const inPlace = args.some((a) => /^-[a-zA-Z]*i/.test(a) || a === "--in-place");
			let hasScript = false;
			const operands = [];
			for (let i = 0; i < args.length; i++) {
				if (/^-[a-zA-Z]*[ef]$/.test(args[i]) || args[i] === "--expression") hasScript = !!++i;
				else if (!args[i].startsWith("-")) operands.push(args[i]);
			}
			const files = hasScript ? operands : operands.slice(1);
			if (inPlace && !isBulk(stage, files)) return `Shell in-place edit. ${EDIT}`;
			if (!inPlace && name === "sed" && files.length) return `Shell file read via sed. ${READ}`;
		}
	}
	return null;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	let raw = "";
	for await (const chunk of process.stdin) raw += chunk;
	const reason = check(JSON.parse(raw).tool_input?.command ?? "");
	if (reason)
		console.log(
			JSON.stringify({
				hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
			}),
		);
}
