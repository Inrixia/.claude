// Vendors shared agent skills from a local checkout into .agents/skills/.
// Run by .github/workflows/update-skills.yml and agents-bootstrap.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GIT_REF = /^[A-Za-z0-9_./-]+$/;
const SKILL_NAME = /^[a-z0-9][a-z0-9-]*$/;

const isValidSkillName = (name) => typeof name === "string" && SKILL_NAME.test(name);

const loadConfig = (root) => {
	const pkgPath = join(root, "package.json");
	if (existsSync(pkgPath)) {
		const pkgConfig = JSON.parse(readFileSync(pkgPath, "utf8")).agentSkills;
		if (pkgConfig !== undefined) return pkgConfig;
	}

	const skillsJsonPath = join(root, ".agents", "skills.json");
	if (existsSync(skillsJsonPath)) return JSON.parse(readFileSync(skillsJsonPath, "utf8"));

	throw new Error(`Missing agentSkills in ${pkgPath} or ${skillsJsonPath}`);
};

/** Loads and validates `agentSkills` config from `package.json` or `.agents/skills.json`. */
export const readConfig = (root) => {
	const raw = loadConfig(root);
	const { source, ref, skills } = raw && typeof raw === "object" ? raw : {};

	if (typeof source !== "string" || !REPO_SLUG.test(source)) {
		throw new Error(`Invalid agentSkills.source: ${source}`);
	}
	if (typeof ref !== "string" || !GIT_REF.test(ref) || ref.startsWith("-")) {
		throw new Error(`Invalid agentSkills.ref: ${ref}`);
	}
	if (!Array.isArray(skills) || skills.some((name) => !isValidSkillName(name))) {
		throw new Error(`Invalid agentSkills.skills: ${JSON.stringify(skills)}`);
	}

	return { source, ref, skills };
};

/** Vendors configured skills from `sourceDir` into `root/.agents/skills` and prunes removed vendored dirs. */
export const vendorSkills = ({ root, sourceDir }) => {
	const { source, ref, skills } = readConfig(root);
	const destRoot = join(root, ".agents", "skills");

	for (const name of skills) {
		const dest = join(destRoot, name);
		if (existsSync(dest) && !existsSync(join(dest, ".vendored"))) {
			throw new Error(`Refusing to overwrite repo-owned skill ${dest} (missing .vendored marker)`);
		}

		const skillMd = join(sourceDir, "skills", name, "SKILL.md");
		if (!existsSync(skillMd)) {
			throw new Error(`Missing SKILL.md for ${name} in ${source}@${ref}`);
		}
	}

	mkdirSync(destRoot, { recursive: true });
	const wanted = new Set(skills);

	for (const name of skills) {
		const src = join(sourceDir, "skills", name);
		const dest = join(destRoot, name);
		rmSync(dest, { recursive: true, force: true });
		cpSync(src, dest, { recursive: true, dereference: true });
		writeFileSync(join(dest, ".vendored"), "");
	}

	// Drop vendored skills no longer listed; repo-owned skills (no .vendored marker) are never touched.
	for (const entry of readdirSync(destRoot, { withFileTypes: true })) {
		if (!entry.isDirectory() || wanted.has(entry.name)) continue;
		const dir = join(destRoot, entry.name);
		if (existsSync(join(dir, ".vendored"))) rmSync(dir, { recursive: true, force: true });
	}
};

if (import.meta.main) {
	const args = process.argv.slice(2);
	const root = process.cwd();

	if (args.length === 1 && args[0] === "config") {
		const { source, ref } = readConfig(root);
		console.log(`source=${source}\nref=${ref}`);
	} else if (args.length === 2 && args[0] === "sync") {
		vendorSkills({ root, sourceDir: args[1] });
	} else {
		console.error("Usage: vendor-skills.mjs <config|sync <sourceDir>>");
		process.exit(1);
	}
}
