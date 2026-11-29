import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { readConfig, vendorSkills } from "./vendor-skills.mjs";

const SCRIPT = join(import.meta.dirname, "vendor-skills.mjs");
const tempDirs = [];

const makeTempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "vendor-skills-test-"));
	tempDirs.push(dir);
	return dir;
};

const writeJson = (path, value) => {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, JSON.stringify(value, null, 2));
};

const createSource = (skills) => {
	const sourceDir = makeTempDir();
	for (const [name, files] of Object.entries(skills)) {
		const dir = join(sourceDir, "skills", name);
		mkdirSync(dir, { recursive: true });
		for (const [relPath, content] of Object.entries(files)) {
			const fullPath = join(dir, relPath);
			mkdirSync(join(fullPath, ".."), { recursive: true });
			writeFileSync(fullPath, content);
		}
	}
	return sourceDir;
};

const snapshotTree = (rootDir, prefix = "") => {
	if (!existsSync(rootDir)) return {};
	const entries = readdirSync(rootDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
	const tree = {};
	for (const entry of entries) {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		const full = join(rootDir, entry.name);
		if (entry.isDirectory()) Object.assign(tree, snapshotTree(full, rel));
		else tree[rel] = readFileSync(full, "utf8");
	}
	return tree;
};

afterEach(() => {
	while (tempDirs.length > 0) {
		rmSync(tempDirs.pop(), { recursive: true, force: true });
	}
});

describe("readConfig", () => {
	test("reads agentSkills from package.json", () => {
		const root = makeTempDir();
		const agentSkills = { source: "Inrixia/.claude", ref: "main", skills: ["code-design"] };
		writeJson(join(root, "package.json"), { name: "app", agentSkills });

		expect(readConfig(root)).toEqual(agentSkills);
	});

	test("falls back to .agents/skills.json when package.json lacks agentSkills", () => {
		const root = makeTempDir();
		const agentSkills = { source: "Inrixia/.claude", ref: "main", skills: ["review"] };
		writeJson(join(root, "package.json"), { name: "app" });
		writeJson(join(root, ".agents", "skills.json"), agentSkills);

		expect(readConfig(root)).toEqual(agentSkills);
	});

	test("throws when config is missing", () => {
		const root = makeTempDir();

		expect(() => readConfig(root)).toThrow(/Missing agentSkills/);
	});

	test.for([
		["source", { source: "bad", ref: "main", skills: ["code-design"] }, /Invalid agentSkills\.source/],
		["leading-dash ref", { source: "Inrixia/.claude", ref: "-main", skills: ["code-design"] }, /Invalid agentSkills\.ref/],
		["skills list", { source: "Inrixia/.claude", ref: "main", skills: ["Bad_Name"] }, /Invalid agentSkills\.skills/],
	])("throws on invalid %s", ([, config, pattern]) => {
		const root = makeTempDir();
		writeJson(join(root, ".agents", "skills.json"), config);

		expect(() => readConfig(root)).toThrow(pattern);
	});
});

describe("vendorSkills", () => {
	test("copies listed skills, writes .vendored, and produces an identical tree on rerun", () => {
		const root = makeTempDir();
		const sourceDir = createSource({
			"code-design": { "SKILL.md": "# code-design\n", "references/ex.md": "example\n" },
			review: { "SKILL.md": "# review\n" },
		});
		writeJson(join(root, "package.json"), {
			agentSkills: { source: "Inrixia/.claude", ref: "main", skills: ["code-design", "review"] },
		});

		vendorSkills({ root, sourceDir });
		const firstTree = snapshotTree(join(root, ".agents", "skills"));

		expect(firstTree).toEqual({
			"code-design/.vendored": "",
			"code-design/references/ex.md": "example\n",
			"code-design/SKILL.md": "# code-design\n",
			"review/.vendored": "",
			"review/SKILL.md": "# review\n",
		});

		vendorSkills({ root, sourceDir });
		expect(snapshotTree(join(root, ".agents", "skills"))).toEqual(firstTree);
	});

	test("prunes a vendored skill removed from the list", () => {
		const root = makeTempDir();
		const sourceDir = createSource({
			"code-design": { "SKILL.md": "# code-design\n" },
			review: { "SKILL.md": "# review\n" },
		});
		writeJson(join(root, "package.json"), {
			agentSkills: { source: "Inrixia/.claude", ref: "main", skills: ["code-design", "review"] },
		});
		vendorSkills({ root, sourceDir });

		writeJson(join(root, "package.json"), {
			agentSkills: { source: "Inrixia/.claude", ref: "main", skills: ["code-design"] },
		});
		vendorSkills({ root, sourceDir });

		expect(snapshotTree(join(root, ".agents", "skills"))).toEqual({
			"code-design/.vendored": "",
			"code-design/SKILL.md": "# code-design\n",
		});
	});

	test("leaves a repo-owned skill directory untouched when unlisted", () => {
		const root = makeTempDir();
		const sourceDir = createSource({ "code-design": { "SKILL.md": "# code-design\n" } });
		writeJson(join(root, ".agents", "skills.json"), {
			source: "Inrixia/.claude",
			ref: "main",
			skills: ["code-design"],
		});

		const localSkill = join(root, ".agents", "skills", "local-only");
		mkdirSync(localSkill, { recursive: true });
		writeFileSync(join(localSkill, "SKILL.md"), "# local\n");

		vendorSkills({ root, sourceDir });

		expect(readFileSync(join(localSkill, "SKILL.md"), "utf8")).toBe("# local\n");
		expect(existsSync(join(localSkill, ".vendored"))).toBe(false);
	});

	test("refuses to overwrite a listed repo-owned skill directory", () => {
		const root = makeTempDir();
		const sourceDir = createSource({ "code-design": { "SKILL.md": "# upstream\n" } });
		writeJson(join(root, ".agents", "skills.json"), {
			source: "Inrixia/.claude",
			ref: "main",
			skills: ["code-design"],
		});

		const ownedSkill = join(root, ".agents", "skills", "code-design");
		mkdirSync(ownedSkill, { recursive: true });
		writeFileSync(join(ownedSkill, "SKILL.md"), "# owned\n");

		expect(() => vendorSkills({ root, sourceDir })).toThrow(/Refusing to overwrite repo-owned skill/);
		expect(readFileSync(join(ownedSkill, "SKILL.md"), "utf8")).toBe("# owned\n");
	});

	test("throws without writing anything when a listed skill is missing from source", () => {
		const root = makeTempDir();
		const sourceDir = createSource({ "code-design": { "SKILL.md": "# code-design\n" } });
		writeJson(join(root, ".agents", "skills.json"), {
			source: "Inrixia/.claude",
			ref: "main",
			skills: ["code-design", "missing-skill"],
		});

		expect(() => vendorSkills({ root, sourceDir })).toThrow(/Missing SKILL\.md for missing-skill/);
		expect(existsSync(join(root, ".agents", "skills"))).toBe(false);
	});
});

describe("vendor-skills CLI", () => {
	test("config prints source and ref lines and sync vendors skills", () => {
		const root = makeTempDir();
		const sourceDir = createSource({ "code-design": { "SKILL.md": "# code-design\n" } });
		writeJson(join(root, "package.json"), {
			agentSkills: { source: "Inrixia/.claude", ref: "main", skills: ["code-design"] },
		});

		const configRun = spawnSync(process.execPath, [SCRIPT, "config"], { cwd: root, encoding: "utf8" });
		expect(configRun.status).toBe(0);
		expect(configRun.stdout.trim()).toBe("source=Inrixia/.claude\nref=main");

		const syncRun = spawnSync(process.execPath, [SCRIPT, "sync", sourceDir], { cwd: root, encoding: "utf8" });
		expect(syncRun.status).toBe(0);
		expect(existsSync(join(root, ".agents", "skills", "code-design", ".vendored"))).toBe(true);
	});

	test("exits 1 with usage on invalid arguments", () => {
		const badRun = spawnSync(process.execPath, [SCRIPT, "unknown"], { encoding: "utf8" });

		expect(badRun.status).toBe(1);
		expect(badRun.stderr).toMatch(/Usage:/);
	});
});
