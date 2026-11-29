#!/usr/bin/env node
// Blocks code edits in a git repo until the session has loaded code-design and the file's language skills.
// Claude: PreToolUse on Skill, Read of SKILL.md, Edit|Write|MultiEdit.
// Antigravity: ~/.gemini/config/plugins/claude-parity/hooks/pre-tool.mjs imports recordLoad/checkEdit.
// Loaded skill names persist per session in $TMPDIR/skills-first/<session>.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const STATE_DIR = join(tmpdir(), "skills-first");
const CODE = /\.(c|cc|cpp|cs|go|h|hpp|java|kt|lua|py|rb|rs|swift|zig|[cm]?[jt]sx?)$/i;

/** Skills an edit to file needs, in load order. */
export function requiredSkills(file) {
	if (!CODE.test(file)) return [];
	const skills = ["code-design"];
	if (/\.[cm]?tsx?$/i.test(file)) skills.push("typescript");
	if (/\.[jt]sx$/i.test(file)) skills.push("react");
	if (/\.rs$/i.test(file)) skills.push("rust");
	if (/\.(test|spec)\.[cm]?[jt]sx?$/i.test(file)) skills.push("vitest");
	return skills;
}

/** Skill name loaded by a Skill-tool call (`skill`) or a SKILL.md read (`path`), else null. */
export const loadedSkill = ({ skill, path }) =>
	skill ? skill.split(":").at(-1) : (/[\\/]skills[\\/]([\w-]+)[\\/]SKILL\.md$/i.exec(path ?? "")?.[1] ?? null);

const stateFile = (session) => join(STATE_DIR, String(session || "default").replace(/[^\w.-]/g, "_"));

export function recordLoad(session, load) {
	const name = loadedSkill(load);
	if (!name) return;
	mkdirSync(STATE_DIR, { recursive: true });
	appendFileSync(stateFile(session), `${name}\n`);
}

function findUp(dir, marker) {
	for (let d = dir; ; d = dirname(d)) {
		if (existsSync(join(d, marker))) return d;
		if (dirname(d) === d) return null;
	}
}

/** Deny reason when file is code in a git repo and a skill it needs is not loaded this session, else null. */
export function checkEdit(session, file, agent) {
	const target = resolve(file);
	const root = findUp(dirname(target), ".git");
	if (!root) return null;
	const loaded = existsSync(stateFile(session)) ? readFileSync(stateFile(session), "utf8").split("\n") : [];
	const home = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
	// Repo-vendored copy first: it is the version the repo pins. Skills installed nowhere are not required.
	const missing = requiredSkills(target)
		.filter((name) => !loaded.includes(name))
		.map((name) => ({
			name,
			path: [join(root, ".agents", "skills", name, "SKILL.md"), join(home, "skills", name, "SKILL.md")].find(existsSync),
		}))
		.filter((s) => s.path);
	if (!missing.length) return null;
	const how =
		agent === "claude"
			? `Skill tool: ${missing.map((s) => `\`${s.name}\``).join(", ")}`
			: `view_file each: ${missing.map((s) => s.path).join(", ")}`;
	return `Load the house skills for ${basename(target)} before editing it: ${how}. Apply them to this change; edits unlock once loaded.`;
}

if (import.meta.main) {
	let raw = "";
	for await (const chunk of process.stdin) raw += chunk;
	const { session_id, tool_name, tool_input = {} } = JSON.parse(raw || "{}");
	if (tool_name === "Skill" || tool_name === "Read") {
		recordLoad(session_id, { skill: tool_input.skill, path: tool_input.file_path });
	} else {
		const reason = checkEdit(session_id, tool_input.file_path ?? "", "claude");
		if (reason)
			console.log(
				JSON.stringify({
					hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
				}),
			);
	}
}
