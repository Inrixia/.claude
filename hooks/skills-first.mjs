#!/usr/bin/env node
// Blocks code edits in a git repo until the agent has loaded code-design, code-readability and the file's language skills.
// Claude: PreToolUse on Skill, Read, Edit|Write|MultiEdit (Read records only SKILL.md paths).
// Antigravity: ~/.gemini/config/plugins/claude-parity/hooks/pre-tool.mjs imports recordLoad/checkEdit.
// Loaded skill names persist per agent in $TMPDIR/skills-first/<agent key>.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { findUp } from "./findUp.mjs";
import { preToolUseDecision } from "./preToolUseDecision.mjs";

const STATE_DIR = join(tmpdir(), "skills-first");
const CODE_FILE = /\.(c|cc|cpp|cs|go|h|hpp|java|kt|lua|py|rb|rs|swift|zig|[cm]?[jt]sx?)$/i;
const TYPESCRIPT_FILE = /\.[cm]?tsx?$/i;
const REACT_FILE = /\.[jt]sx$/i;
const RUST_FILE = /\.rs$/i;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/i;
const SKILL_MD_PATH = /[\\/]skills[\\/]([\w-]+)[\\/]SKILL\.md$/i;
const INVALID_KEY_CHARS = /[^\w.-]/g;

/** Skills an edit to file needs, in load order. */
export const requiredSkills = (file) => {
	if (!CODE_FILE.test(file)) return [];

	const skills = ["code-design", "code-readability"];
	if (TYPESCRIPT_FILE.test(file)) skills.push("typescript");
	if (REACT_FILE.test(file)) skills.push("react");
	if (RUST_FILE.test(file)) skills.push("rust");
	if (TEST_FILE.test(file)) skills.push("vitest");
	return skills;
};

/** Skill name loaded by a Skill-tool call (`skill`) or a SKILL.md read (`path`), else null. */
export const loadedSkill = ({ skill, path }) => {
	if (skill) return skill.split(":").at(-1);
	return SKILL_MD_PATH.exec(path ?? "")?.[1] ?? null;
};

const stateFile = (agentKey) => {
	const safeKey = String(agentKey || "default").replace(INVALID_KEY_CHARS, "_");
	return join(STATE_DIR, safeKey);
};

export const recordLoad = (agentKey, load) => {
	const name = loadedSkill(load);
	if (!name) return;

	mkdirSync(STATE_DIR, { recursive: true });
	appendFileSync(stateFile(agentKey), `${name}\n`);
};

/** Deny reason when file is code in a git repo and a skill it needs is not loaded by this agent, else null. */
export const checkEdit = (agentKey, file, agent) => {
	const target = resolve(file);
	const root = findUp(dirname(target), ".git");
	if (!root) return null;

	const state = stateFile(agentKey);
	const loaded = existsSync(state) ? readFileSync(state, "utf8").split("\n") : [];
	const home = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");

	// Repo-vendored copy first: it is the version the repo pins. Skills installed nowhere are not required.
	const missing = requiredSkills(target)
		.filter((name) => !loaded.includes(name))
		.map((name) => {
			const vendoredPath = join(root, ".agents", "skills", name, "SKILL.md");
			const installedPath = join(home, "skills", name, "SKILL.md");
			return { name, path: [vendoredPath, installedPath].find(existsSync) };
		})
		.filter((skill) => skill.path);
	if (!missing.length) return null;

	const skillToolCall = `Skill tool: ${missing.map((skill) => `\`${skill.name}\``).join(", ")}`;
	const filesToView = `view_file each: ${missing.map((skill) => skill.path).join(", ")}`;
	const how = agent === "claude" ? skillToolCall : filesToView;
	return `Load the house skills for ${basename(target)} before editing it: ${how}. Apply them to this change; edits unlock once loaded.`;
};

if (import.meta.main) {
	let raw = "";
	for await (const chunk of process.stdin) raw += chunk;
	const { session_id, agent_id, tool_name, tool_input = {} } = JSON.parse(raw || "{}");

	// Subagents share the parent's session_id but not its context.
	const agentKey = agent_id ? `${session_id}-${agent_id}` : session_id;
	if (tool_name === "Skill" || tool_name === "Read") {
		recordLoad(agentKey, { skill: tool_input.skill, path: tool_input.file_path });
	} else {
		const reason = checkEdit(agentKey, tool_input.file_path ?? "", "claude");
		if (reason) preToolUseDecision("deny", reason);
	}
}
