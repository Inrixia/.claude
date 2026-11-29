#!/usr/bin/env node
// Create each GitHub App manually (see README), save the PEM as <agent>.pem and
// {"bots":{"<agent>":{"appId":N}}} in the bots dir, then run this script to sync config.json.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { createAppJwt, getBotsDir, githubApi } from "./agent-gh-token.mjs";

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

const lockDownBotsDir = (dir) => {
	mkdirSync(dir, { recursive: true });
	try {
		if (process.platform === "win32") {
			const grant = `${userInfo().username}:(OI)(CI)F`;
			execFileSync("icacls", [dir, "/inheritance:r", "/grant:r", grant], { stdio: "ignore", windowsHide: true });
		} else {
			chmodSync(dir, 0o700);
		}
	} catch (err) {
		throw new Error(`lock down bots dir ${dir}: ${err.message}`, { cause: err });
	}
};

const syncBots = async () => {
	const dir = getBotsDir();
	lockDownBotsDir(dir);

	const configPath = join(dir, "config.json");
	const existing = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : null;
	const bots = existing?.bots ?? {};

	for (const agent of ["claude", "gemini"]) {
		const bot = bots[agent];
		const pemFile = bot?.pemFile || `${agent}.pem`;
		const pemPath = join(dir, pemFile);
		if (!bot?.appId || !existsSync(pemPath)) {
			console.warn(`[${agent}] skipped: missing appId or ${pemFile}`);
			continue;
		}

		const jwt = createAppJwt(bot.appId, readFileSync(pemPath, "utf8"));
		const { name, slug } = await githubApi("/app", { jwt });
		const { id: botId } = await githubApi(`/users/${encodeURIComponent(`${slug}[bot]`)}`);
		const [installation] = await githubApi("/app/installations", { jwt });

		const updatedBot = { ...bot, name, slug, botId, pemFile };
		if (!installation) {
			delete updatedBot.installationId;
			console.warn(`[${agent}] app is not installed: https://github.com/apps/${slug}/installations/new`);
			process.exitCode = 1;
		} else {
			updatedBot.installationId = installation.id;
			const missing = Object.entries(REQUIRED_PERMISSIONS).filter(
				([permission, level]) =>
					installation.permissions?.[permission] !== level && installation.permissions?.[permission] !== "write",
			);
			if (missing.length) {
				const missingList = missing.map(([permission, level]) => `${permission}:${level}`).join(", ");
				console.warn(`[${agent}] installation lacks: ${missingList} (update the App, then accept on the installation)`);
				process.exitCode = 1;
			}
		}

		bots[agent] = updatedBot;
		console.log(`Co-authored-by: ${slug}[bot] <${botId}+${slug}[bot]@users.noreply.github.com>`);
	}

	writeFileSync(configPath, JSON.stringify({ bots }, null, 2) + "\n");
	console.log("Remember to update git-hooks/agent-trailers.sh if trailers changed.");
};

if (import.meta.main) {
	await syncBots();
}
