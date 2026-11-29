#!/usr/bin/env node
// Makes gh and git HTTPS github.com auth act as the agent's GitHub App bot. Keeps a fresh token in
// ghConfigDir(agent)/hosts.yml (atomic write; Claude: settings.json env + PreToolUse Bash if="Bash(gh *)";
// Antigravity: pre-tool hook imports checkGh/ghInvocations/hasBotGhConfigDir and sets GH_CONFIG_DIR inline;
// `credential <agent>` CLI prints git credential fill lines for git-hooks/credential.sh).
// Parses gh invocations via shellCommands.mjs; asks on merge, denies personal-account auth.
// PEMs and config.json stay in ~/.config/gh-agent-bots, which only hook processes read.
import { createSign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { preToolUseDecision } from "./preToolUseDecision.mjs";
import { commands, invocations } from "./shellCommands.mjs";

const TOKEN_MAX_AGE_MS = 50 * 60_000;
const API_TIMEOUT_MS = 5000;
const GH_BIN = /(^|[\\/])gh(\.exe)?$/i;
const PR_MERGE_API = /\/pulls\/\d+\/merge$/;
const OAUTH_TOKEN_LINE = /^\s*oauth_token:\s*(\S+)/m;
const TOKEN_ASSIGN = /^(?:\$env:)?(GH_TOKEN|GITHUB_TOKEN)=/i;
const GH_CONFIG_ASSIGN = /^(?:\$env:)?GH_CONFIG_DIR=(.*)$/i;
const PS_AUTH_VAR = /^\$env:(GH_TOKEN|GITHUB_TOKEN|GH_CONFIG_DIR)$/i;
const BOT_CONFIG_DIR_VALUE = /agent-gh/i;
const UNSET_GH_CONFIG = /^(?:env:)?GH_CONFIG_DIR$/i;
const ENV_UNSET_FLAG = /^--unset=GH_CONFIG_DIR$/i;
const SET_ENV_CMD = /^(?:export|set)$/i;
const UNSET_ENV_CMD = /^(?:unset|remove-item|rm|del)$/i;
const GH_FLAGS_WITH_VALUE = new Set([
	"-R",
	"--repo",
	"-H",
	"--hostname",
	"-X",
	"--method",
	"-f",
	"--raw-field",
	"-F",
	"--field",
	"-t",
	"--template",
	"-q",
	"--jq",
]);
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

export const githubApi = async (path, { jwt, method = "GET" } = {}) => {
	const headers = {
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
		"User-Agent": "agent-gh-token",
	};
	if (jwt) headers.Authorization = `Bearer ${jwt}`;

	const res = await fetch(`https://api.github.com${path}`, {
		method,
		headers,
		signal: AbortSignal.timeout(API_TIMEOUT_MS),
	});
	if (!res.ok) throw new Error(`GitHub API ${method} ${path}: HTTP ${res.status}`);
	return res.json();
};

const isFresh = (file) => existsSync(file) && Date.now() - statSync(file).mtimeMs < TOKEN_MAX_AGE_MS;

const resolveInstallationId = async (bot, slug, jwt) => {
	if (bot.installationId) return bot.installationId;

	// shortcut: uses the first installation only; pick by account login if the Apps get installed on orgs.
	const installations = await githubApi("/app/installations", { jwt });
	const installationId = installations[0]?.id;
	if (!installationId) throw new Error(`${slug} is not installed: https://github.com/apps/${slug}/installations/new`);
	return installationId;
};

const writeHostsFile = (dir, slug, token) => {
	mkdirSync(dir, { recursive: true });
	const hostsFile = join(dir, "hosts.yml");
	const tempPath = join(dir, `hosts.yml.${process.pid}.tmp`);
	const hostsYaml = `github.com:\n    oauth_token: ${token}\n    user: ${slug}[bot]\n    git_protocol: https\n`;
	writeFileSync(tempPath, hostsYaml, { mode: 0o600 });

	try {
		renameSync(tempPath, hostsFile);
		return true;
	} catch (err) {
		rmSync(tempPath, { force: true });
		if (isFresh(hostsFile)) return false;
		throw err;
	}
};

/** Mints a new installation token when hosts.yml is missing or >= 50 minutes old. */
export const ensureToken = async (agent, botsDir = getBotsDir()) => {
	const dir = ghConfigDir(agent);
	if (isFresh(join(dir, "hosts.yml"))) return false;

	const configPath = join(botsDir, "config.json");
	const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : null;
	const bot = config?.bots?.[agent];
	if (!bot?.appId) throw new Error(`${agent} bot is not set up: run node ~/.claude/hooks/setup-gh-apps.mjs`);

	const slug = bot.slug || `inrixia-${agent}`;
	const pem = readFileSync(join(botsDir, bot.pemFile || `${agent}.pem`), "utf8");
	const jwt = createAppJwt(bot.appId, pem);

	const installationId = await resolveInstallationId(bot, slug, jwt);
	const { token } = await githubApi(`/app/installations/${installationId}/access_tokens`, { jwt, method: "POST" });
	return writeHostsFile(dir, slug, token);
};

/** Return the argument list for each gh invocation in cmd, including inside `sh|bash -c`. */
export const ghInvocations = (cmd) => invocations(cmd, GH_BIN).map(({ args }) => args);

const positionalArgs = (args) => {
	const positional = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") {
			positional.push(...args.slice(i + 1));
			break;
		}
		if (GH_FLAGS_WITH_VALUE.has(arg)) {
			i++;
		} else if (!arg.startsWith("-")) {
			positional.push(arg);
		}
	}
	return positional;
};

const isMerge = (args) => {
	const positional = positionalArgs(args);
	if (positional[0] === "pr" && positional[1] === "merge") return true;
	return positional[0] === "api" && positional.some((arg) => PR_MERGE_API.test(arg));
};

const isBotConfigAssign = (entry) => {
	const match = entry.match(GH_CONFIG_ASSIGN);
	return Boolean(match && BOT_CONFIG_DIR_VALUE.test(match[1]));
};

const isPersonalEnvEntry = (entry) => {
	if (TOKEN_ASSIGN.test(entry)) return true;
	if (ENV_UNSET_FLAG.test(entry) || UNSET_GH_CONFIG.test(entry)) return true;
	const configMatch = entry.match(GH_CONFIG_ASSIGN);
	return Boolean(configMatch && !BOT_CONFIG_DIR_VALUE.test(configMatch[1]));
};

const envAssignmentsInCommand = (words) => {
	const first = words[0];
	if (!first) return [];

	if (SET_ENV_CMD.test(first)) return words.slice(1);
	if (PS_AUTH_VAR.test(first) && words[1] === "=") return [`${first}=${words[2] ?? ""}`];
	if (TOKEN_ASSIGN.test(first) || GH_CONFIG_ASSIGN.test(first)) return [first];
	return [];
};

const unsetsGhConfigDir = (words) => {
	const first = words[0];
	return Boolean(first && UNSET_ENV_CMD.test(first) && words.slice(1).some((arg) => UNSET_GH_CONFIG.test(arg)));
};

/** True when cmd explicitly sets GH_CONFIG_DIR to an agent-gh bot directory. */
export const hasBotGhConfigDir = (cmd) => {
	if (invocations(cmd, GH_BIN).some(({ env }) => env.some(isBotConfigAssign))) return true;
	return commands(cmd).some((words) => envAssignmentsInCommand(words).some(isBotConfigAssign));
};

/** Deny reason when cmd runs gh with any auth other than the bot's, else null. */
export const checkPersonalGh = (cmd) => {
	const ghCalls = invocations(cmd, GH_BIN);
	if (!ghCalls.length) return null;

	const hasPersonalCallEnv = ghCalls.some(({ env }) => env.some(isPersonalEnvEntry));
	const hasPersonalStatement = commands(cmd).some(
		(words) => unsetsGhConfigDir(words) || envAssignmentsInCommand(words).some(isPersonalEnvEntry),
	);
	return hasPersonalCallEnv || hasPersonalStatement ? PERSONAL_GH_DENY : null;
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
