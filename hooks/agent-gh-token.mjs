#!/usr/bin/env node
// Makes gh and git HTTPS github.com auth act as the agent's GitHub App bot. Keeps a fresh token in
// ghConfigDir(agent)/hosts.yml (atomic write; Claude: settings.json env + PreToolUse Bash if="Bash(gh *)";
// Antigravity: pre-tool hook imports checkGh/ghInvocations/BOT_GH_CONFIG_DIR and sets GH_CONFIG_DIR inline;
// `credential <agent>` CLI prints git credential fill lines for git-hooks/credential.sh).
// Parses gh invocations via git-guardrails.mjs commands(); asks on merge, denies personal-account auth.
// PEMs and config.json stay in ~/.config/gh-agent-bots, which only hook processes read.
import { createSign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { commands } from "./git-guardrails.mjs";
import { preToolUseDecision } from "./preToolUseDecision.mjs";

const TOKEN_MAX_AGE_MS = 50 * 60_000;
const API_TIMEOUT_MS = 5000;
const GH_BIN = /(^|[\\/])gh(\.exe)?$/i;
const SHELL_BIN = /(^|[\\/])(ba|z|da)?sh(\.exe)?$/i;
const PR_MERGE_API = /\/pulls\/\d+\/merge$/;
const OAUTH_TOKEN_LINE = /^\s*oauth_token:\s*(\S+)/m;
const BOT_ASSIGN_VALUE = String.raw`\s*=\s*["']?[^"'\s;]*agent-gh`;
export const BOT_GH_CONFIG_DIR = new RegExp(`GH_CONFIG_DIR${BOT_ASSIGN_VALUE}`);
// Any token or config dir other than the bot's (ghConfigDir paths contain "agent-gh") is the personal fallback.
const PERSONAL_AUTH = new RegExp(String.raw`\b(GH_TOKEN|GITHUB_TOKEN)\b|GH_CONFIG_DIR(?!${BOT_ASSIGN_VALUE})`);
const PERSONAL_GH_DENY =
	"Runs gh as the user's personal account. Agents never act as the user's account: stop and report the missing bot permission.";

export const getBotsDir = () => process.env.GH_AGENT_BOTS_DIR || join(homedir(), ".config", "gh-agent-bots");
export const ghConfigDir = (agent) => {
	const cacheRoot = process.env.AGENT_GH_CACHE_DIR || join(homedir(), ".cache", "agent-gh");
	return join(cacheRoot, agent);
};

export const createAppJwt = (appId, pem) => {
	const toBase64Url = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
	const nowSeconds = Math.floor(Date.now() / 1000);
	const header = toBase64Url({ alg: "RS256", typ: "JWT" });
	const payload = toBase64Url({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: String(appId) });

	const unsigned = `${header}.${payload}`;
	const signature = createSign("RSA-SHA256").update(unsigned).sign(pem, "base64url");
	return `${unsigned}.${signature}`;
};

const isFresh = (file) => existsSync(file) && Date.now() - statSync(file).mtimeMs < TOKEN_MAX_AGE_MS;

/** Mints a new installation token when hosts.yml is missing or >= 50 minutes old. */
export const ensureToken = async (agent, botsDir = getBotsDir()) => {
	const dir = ghConfigDir(agent);
	const hostsFile = join(dir, "hosts.yml");
	if (isFresh(hostsFile)) return false;

	const configPath = join(botsDir, "config.json");
	const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : null;
	const bot = config?.bots?.[agent];
	if (!bot?.appId) throw new Error(`${agent} bot is not set up: run node ~/.claude/hooks/setup-gh-apps.mjs`);

	const slug = bot.slug || `inrixia-${agent}`;
	const pem = readFileSync(join(botsDir, bot.pemFile || `${agent}.pem`), "utf8");
	const headers = {
		Accept: "application/vnd.github+json",
		Authorization: `Bearer ${createAppJwt(bot.appId, pem)}`,
		"X-GitHub-Api-Version": "2022-11-28",
		"User-Agent": "agent-gh-token",
	};
	const api = async (path, method = "GET") => {
		const res = await fetch(`https://api.github.com${path}`, {
			method,
			headers,
			signal: AbortSignal.timeout(API_TIMEOUT_MS),
		});
		if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status}`);
		return res.json();
	};

	// shortcut: uses the first installation only; pick by account login if the Apps get installed on orgs.
	const installationId = bot.installationId ?? (await api("/app/installations"))[0]?.id;
	if (!installationId) throw new Error(`${slug} is not installed: https://github.com/apps/${slug}/installations/new`);
	const { token } = await api(`/app/installations/${installationId}/access_tokens`, "POST");

	mkdirSync(dir, { recursive: true });
	const tempPath = join(dir, `hosts.yml.${process.pid}.tmp`);
	const hostsYaml = `github.com:\n    oauth_token: ${token}\n    user: ${slug}[bot]\n    git_protocol: https\n`;
	writeFileSync(tempPath, hostsYaml, { mode: 0o600 });

	try {
		renameSync(tempPath, hostsFile);
	} catch (err) {
		rmSync(tempPath, { force: true });
		if (isFresh(hostsFile)) return false;
		throw err;
	}

	return true;
};

const isGh = (word) => GH_BIN.test(word);
const isShell = (word) => SHELL_BIN.test(word);

/** Return the argument list for each gh invocation in cmd, including inside `sh|bash -c`. */
export const ghInvocations = (cmd) => {
	const invocations = [];
	for (const words of commands(cmd)) {
		for (let i = 0; i < words.length; i++) {
			if (isShell(words[i]) && words[i + 1] === "-c" && words[i + 2]) {
				invocations.push(...ghInvocations(words[i + 2]));
			} else if (isGh(words[i])) {
				invocations.push(words.slice(i + 1));
				break;
			}
		}
	}
	return invocations;
};

const isMerge = (args) => {
	const prIndex = args.indexOf("pr");
	if (prIndex !== -1 && args[prIndex + 1] === "merge") return true;
	return args.includes("api") && args.some((arg) => PR_MERGE_API.test(arg));
};

/** Deny reason when cmd runs gh with any auth other than the bot's, else null. */
export const checkPersonalGh = (cmd) => {
	const hasPersonalAuth = ghInvocations(cmd).length > 0 && PERSONAL_AUTH.test(cmd);
	return hasPersonalAuth ? PERSONAL_GH_DENY : null;
};

/** Refreshes the bot token before gh runs. Returns a reason when the user must confirm, else null. */
export const checkGh = async (cmd, agent) => {
	const invocations = ghInvocations(cmd);
	if (!invocations.length) return null;

	try {
		await ensureToken(agent);
	} catch (err) {
		// gh then fails auth; checkPersonalGh denies any personal-account retry.
		console.error(`agent-gh-token: ${err.message}`);
	}

	if (invocations.some(isMerge)) return "Confirm gh pr merge.";
	return null;
};

if (import.meta.main) {
	if (process.argv[2] === "credential") {
		const agent = process.argv[3];
		try {
			await ensureToken(agent);
			const hostsYaml = readFileSync(join(ghConfigDir(agent), "hosts.yml"), "utf8");
			const token = hostsYaml.match(OAUTH_TOKEN_LINE)?.[1];
			if (!token) throw new Error("oauth_token missing in hosts.yml");
			process.stdout.write(`username=x-access-token\npassword=${token}\n`);
		} catch (err) {
			console.error(`agent-gh-token: ${err.message}`);
			process.exitCode = 1;
		}
	} else {
		let raw = "";
		for await (const chunk of process.stdin) raw += chunk;
		const cmd = JSON.parse(raw || "{}").tool_input?.command ?? "";

		const denied = checkPersonalGh(cmd);
		const reason = denied ?? (await checkGh(cmd, process.argv[2]));
		if (reason) preToolUseDecision(denied ? "deny" : "ask", reason);
	}
}
