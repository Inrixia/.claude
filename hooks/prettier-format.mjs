// PostToolUse(Edit|Write): run prettier on the edited file when the project has a prettier config.
// Uses the project's prettier, else the global one. Never fails the tool call.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { readHookInput } from "./hookIo.mjs";

const CONFIGS = [".prettierrc", ".prettierrc.json", ".prettierrc.json5", ".prettierrc.yaml", ".prettierrc.yml", ".prettierrc.toml"]
	.concat(["js", "cjs", "mjs", "ts"].flatMap((ext) => [`.prettierrc.${ext}`, `prettier.config.${ext}`]));
const IGNORED_DIRS = /[\\/](node_modules|\.git)[\\/]/;
const PRETTIER_TIMEOUT_MS = 15_000;

const hasPrettierKey = (pkg) => {
	try {
		return "prettier" in JSON.parse(readFileSync(pkg, "utf8"));
	} catch {
		return false;
	}
};

const findPrettierRoot = (file) => {
	let root = dirname(file);
	for (;;) {
		if (CONFIGS.some((config) => existsSync(join(root, config))) || hasPrettierKey(join(root, "package.json"))) {
			return root;
		}
		const parent = dirname(root);
		if (parent === root || existsSync(join(root, ".git"))) return null;
		root = parent;
	}
};

const resolvePrettierPkg = (root) => {
	try {
		return createRequire(join(root, "noop.js")).resolve("prettier/package.json");
	} catch {
		const globalPkg = join(dirname(process.execPath), "node_modules", "prettier", "package.json");
		return existsSync(globalPkg) ? globalPkg : null;
	}
};

/** Format `file` with Prettier when its project has a Prettier config; silently no-ops on errors. */
export const formatFile = (file) => {
	if (!file || IGNORED_DIRS.test(file) || !existsSync(file)) return;

	const root = findPrettierRoot(file);
	if (!root) return;

	const pkgPath = resolvePrettierPkg(root);
	if (!pkgPath) return;

	try {
		const { bin } = JSON.parse(readFileSync(pkgPath, "utf8"));
		const binPath = join(dirname(pkgPath), typeof bin === "string" ? bin : bin.prettier);
		execFileSync(process.execPath, [binPath, "--write", "--ignore-unknown", "--log-level", "silent", file], {
			cwd: root,
			stdio: "ignore",
			timeout: PRETTIER_TIMEOUT_MS,
			windowsHide: true,
		});
	} catch {
		// syntax errors mid-edit, ignored files or unreadable package.json: leave as-is
	}
};

if (import.meta.main) {
	try {
		const input = await readHookInput();
		formatFile(input.tool_input?.file_path);
	} catch {
		// Never fails the tool call.
	}
}
