// PostToolUse(Edit|Write): run prettier on the edited file when the project has a prettier config.
// Uses the project's prettier, else the global one. Never fails the tool call.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const CONFIGS = [".prettierrc", ".prettierrc.json", ".prettierrc.json5", ".prettierrc.yaml", ".prettierrc.yml", ".prettierrc.toml"]
	.concat(["js", "cjs", "mjs", "ts"].flatMap((ext) => [`.prettierrc.${ext}`, `prettier.config.${ext}`]));
const IGNORED_DIRS = /[\\/](node_modules|\.git)[\\/]/;

const hasPrettierKey = (pkg) => {
	try {
		return "prettier" in JSON.parse(readFileSync(pkg, "utf8"));
	} catch {
		return false;
	}
};

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
const file = JSON.parse(raw).tool_input?.file_path;
if (!file || IGNORED_DIRS.test(file)) process.exit(0);

let root = dirname(file);
for (;;) {
	if (CONFIGS.some((c) => existsSync(join(root, c))) || hasPrettierKey(join(root, "package.json"))) break;
	const up = dirname(root);
	if (up === root || existsSync(join(root, ".git"))) process.exit(0); // project doesn't use prettier
	root = up;
}

let pkgPath;
try {
	pkgPath = createRequire(join(root, "noop.js")).resolve("prettier/package.json");
} catch {
	pkgPath = join(dirname(process.execPath), "node_modules", "prettier", "package.json");
	if (!existsSync(pkgPath)) process.exit(0);
}
const { bin } = JSON.parse(readFileSync(pkgPath, "utf8"));
const binPath = join(dirname(pkgPath), typeof bin === "string" ? bin : bin.prettier);

try {
	execFileSync(process.execPath, [binPath, "--write", "--ignore-unknown", "--log-level", "silent", file], {
		cwd: root,
		stdio: "ignore",
		timeout: 15000,
	});
} catch {
	// syntax errors mid-edit, ignored files: leave as-is
}
