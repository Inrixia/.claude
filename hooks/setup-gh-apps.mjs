#!/usr/bin/env node
// Create each GitHub App manually (see README), save the PEM as <agent>.pem and
// {"bots":{"<agent>":{"appId":N}}} in the bots dir, then run this script to sync config.json.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAppJwt, getBotsDir } from "./agent-gh-token.mjs";

const lockDownBotsDir = (dir) => {
	mkdirSync(dir, { recursive: true });
	try {
		if (process.platform === "win32") {
			execFileSync("icacls", [dir, "/inheritance:r", "/grant:r", `${process.env.USERNAME || "Inrixia"}:(OI)(CI)F`], { stdio: "ignore", windowsHide: true });
		} else chmodSync(dir, 0o700);
	} catch {}
};

const gh = async (path, jwt) => {
	const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "setup-gh-apps" };
	if (jwt) headers.Authorization = `Bearer ${jwt}`;
	const res = await fetch(`https://api.github.com${path}`, { headers, signal: AbortSignal.timeout(5000) });
	if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
	return res.json();
};

// Keep in sync with README "Create the Apps". workflows: pushes and merges touching .github/workflows are refused without it.
// actions write: re-running failed jobs and dispatching workflows.
const REQUIRED_PERMISSIONS = {
	contents: "write",
	pull_requests: "write",
	issues: "write",
	workflows: "write",
	actions: "write",
	metadata: "read",
	checks: "read",
	statuses: "read",
};

const dir = getBotsDir();
lockDownBotsDir(dir);
const cfgPath = join(dir, "config.json");
const bots = (existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, "utf8")).bots : null) ?? {};

for (const agent of ["claude", "gemini"]) {
	const bot = bots[agent];
	const pemFile = bot?.pemFile || `${agent}.pem`;
	if (!bot?.appId || !existsSync(join(dir, pemFile))) {
		console.warn(`[${agent}] skipped: missing appId or ${pemFile}`);
		continue;
	}
	const jwt = createAppJwt(bot.appId, readFileSync(join(dir, pemFile), "utf8"));
	const { name, slug } = await gh("/app", jwt);
	const { id: botId } = await gh(`/users/${encodeURIComponent(`${slug}[bot]`)}`);
	const [inst] = await gh("/app/installations", jwt);
	const missing = Object.entries(REQUIRED_PERMISSIONS).filter(
		([perm, level]) => inst?.permissions?.[perm] !== level && inst?.permissions?.[perm] !== "write",
	);
	if (missing.length) {
		console.warn(`[${agent}] installation lacks: ${missing.map(([p, l]) => `${p}:${l}`).join(", ")} (update the App, then accept on the installation)`);
		process.exitCode = 1;
	}
	bots[agent] = { ...bot, name, slug, botId, pemFile, installationId: inst?.id };
	console.log(`Co-authored-by: ${slug}[bot] <${botId}+${slug}[bot]@users.noreply.github.com>`);
}
writeFileSync(cfgPath, JSON.stringify({ bots }, null, 2) + "\n");
console.log("Remember to update git-hooks/agent-trailers.sh if trailers changed.");
