import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { checkGh, checkPersonalGh, ensureToken, ghInvocations, hasBotGhConfigDir } from "./agent-gh-token.mjs";

const CLAUDE_TRAILER = "Co-authored-by: inrixia-claude[bot] <362196009+inrixia-claude[bot]@users.noreply.github.com>";
const GEMINI_TRAILER = "Co-authored-by: inrixia-gemini[bot] <362196702+inrixia-gemini[bot]@users.noreply.github.com>";

const HOOK_SCRIPT = fileURLToPath(new URL("../git-hooks/agent-trailers.sh", import.meta.url)).replace(/\\/g, "/");
const CRED_SCRIPT = fileURLToPath(new URL("../git-hooks/credential.sh", import.meta.url)).replace(/\\/g, "/");

let root;
let repo;
let savedEnv;

const gitEnv = (env, ...args) =>
	execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env: env ? { ...process.env, ...env } : process.env });
const git = (...args) => gitEnv(null, ...args);
const lastMsg = () => git("log", "-1", "--format=%B");
const count = (str, sub) => str.split(sub).length - 1;

beforeAll(() => {
	savedEnv = {
		CLAUDECODE: process.env.CLAUDECODE,
		ANTIGRAVITY_AGENT: process.env.ANTIGRAVITY_AGENT,
		GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
		GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
		GH_AGENT_BOTS_DIR: process.env.GH_AGENT_BOTS_DIR,
		AGENT_GH_CACHE_DIR: process.env.AGENT_GH_CACHE_DIR,
	};
	delete process.env.CLAUDECODE;
	delete process.env.ANTIGRAVITY_AGENT;

	root = mkdtempSync(join(tmpdir(), "agent-attr-"));
	const gitConfig = join(root, "gitconfig");
	writeFileSync(
		gitConfig,
		`[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n` +
			`[hook "agent-trailers"]\n\tcommand = sh \\"${HOOK_SCRIPT}\\"\n\tevent = prepare-commit-msg\n` +
			`[credential]\n\thelper =\n\thelper = !sh \\"${CRED_SCRIPT}\\"\n`,
	);
	Object.assign(process.env, {
		GIT_CONFIG_GLOBAL: gitConfig,
		GIT_CONFIG_NOSYSTEM: "1",
		GH_AGENT_BOTS_DIR: join(root, "bots"),
		AGENT_GH_CACHE_DIR: join(root, "cache"),
	});

	repo = join(root, "repo");
	execFileSync("git", ["init", "-q", repo]);
	writeFileSync(join(repo, "init.txt"), "init\n");
	git("add", ".");
	git("commit", "-qm", "init");
});

afterEach(() => {
	vi.restoreAllMocks();
});

afterAll(() => {
	for (const [key, val] of Object.entries(savedEnv)) {
		if (val === undefined) delete process.env[key];
		else process.env[key] = val;
	}
	rmSync(root, { recursive: true, force: true });
});

describe("agent-trailers git hook", () => {
	test("adds exactly one claude trailer when CLAUDECODE=1", () => {
		writeFileSync(join(repo, "a.txt"), "a\n");
		git("add", "a.txt");
		gitEnv({ CLAUDECODE: "1" }, "commit", "-qm", "claude change");

		expect(count(lastMsg(), CLAUDE_TRAILER)).toBe(1);
		expect(count(lastMsg(), "Co-authored-by")).toBe(1);
	});

	test("keeps a single claude trailer when amending a commit that already has one", () => {
		writeFileSync(join(repo, "amend.txt"), "amend\n");
		git("add", "amend.txt");
		gitEnv({ CLAUDECODE: "1" }, "commit", "-qm", "initial claude change");
		gitEnv({ CLAUDECODE: "1" }, "commit", "-q", "--amend", "-m", `claude change\n\n${CLAUDE_TRAILER}`);

		expect(count(lastMsg(), CLAUDE_TRAILER)).toBe(1);
	});

	test("adds exactly one gemini trailer when ANTIGRAVITY_AGENT=1", () => {
		writeFileSync(join(repo, "g.txt"), "g\n");
		git("add", "g.txt");
		gitEnv({ ANTIGRAVITY_AGENT: "1" }, "commit", "-qm", "gemini change");

		expect(count(lastMsg(), GEMINI_TRAILER)).toBe(1);
		expect(count(lastMsg(), "Co-authored-by")).toBe(1);
	});

	test("adds no trailer for human commits", () => {
		writeFileSync(join(repo, "b.txt"), "b\n");
		git("add", "b.txt");
		git("commit", "-qm", "human change");

		expect(count(lastMsg(), "Co-authored-by")).toBe(0);
	});

	test("runs alongside repo-local core.hooksPath (husky)", () => {
		mkdirSync(join(repo, ".husky"));
		writeFileSync(join(repo, ".husky", "prepare-commit-msg"), '#!/bin/sh\necho "husky ran" >> "$1"\n');
		git("config", "core.hooksPath", ".husky");
		writeFileSync(join(repo, "c.txt"), "c\n");
		git("add", "c.txt");
		gitEnv({ ANTIGRAVITY_AGENT: "1" }, "commit", "-qm", "with husky");

		expect(lastMsg()).toMatch(/husky ran/);
		expect(count(lastMsg(), GEMINI_TRAILER)).toBe(1);
		git("config", "--unset", "core.hooksPath");
	});

	test("adds no trailer when rebasing human commits under CLAUDECODE=1", () => {
		writeFileSync(join(repo, "h.txt"), "h\n");
		git("add", "h.txt");
		git("commit", "-qm", "human before rebase");
		gitEnv({ CLAUDECODE: "1" }, "rebase", "-f", "HEAD~1");

		expect(count(lastMsg(), "Co-authored-by")).toBe(0);
	});

	test("adds no trailer when cherry-picking a human commit under CLAUDECODE=1", () => {
		git("checkout", "-qb", "side", "HEAD~1");
		writeFileSync(join(repo, "cp.txt"), "cp\n");
		git("add", "cp.txt");
		git("commit", "-qm", "human for cherry-pick");
		git("checkout", "-q", "main");
		gitEnv({ CLAUDECODE: "1" }, "cherry-pick", "side");

		expect(count(lastMsg(), "Co-authored-by")).toBe(0);
	});

	test("adds no trailer when resolving a conflicted merge under CLAUDECODE=1", () => {
		writeFileSync(join(repo, "m.txt"), "base\n");
		git("add", "m.txt");
		git("commit", "-qm", "merge base");
		git("checkout", "-qb", "conflict");
		writeFileSync(join(repo, "m.txt"), "theirs\n");
		git("commit", "-qam", "theirs");
		git("checkout", "-q", "main");
		writeFileSync(join(repo, "m.txt"), "ours\n");
		git("commit", "-qam", "ours");
		expect(() => git("merge", "conflict")).toThrow();
		writeFileSync(join(repo, "m.txt"), "resolved\n");
		git("add", "m.txt");
		gitEnv({ CLAUDECODE: "1" }, "commit", "-qm", "resolve conflict");

		expect(count(lastMsg(), "Co-authored-by")).toBe(0);
	});
});

describe("ensureToken", () => {
	const staleTime = new Date(Date.now() - 55 * 60_000);
	let hostsFile;
	let botsConfig;

	beforeAll(() => {
		const cache = join(root, "cache", "claude");
		hostsFile = join(cache, "hosts.yml");
		mkdirSync(cache, { recursive: true });

		const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
		const botsDir = join(root, "bots");
		botsConfig = join(botsDir, "config.json");
		mkdirSync(botsDir, { recursive: true });
		writeFileSync(join(botsDir, "claude.pem"), privateKey.export({ type: "pkcs8", format: "pem" }));
	});

	beforeEach(() => {
		writeFileSync(hostsFile, "github.com:\n    oauth_token: ghs_cached\n");
		writeFileSync(botsConfig, JSON.stringify({ bots: { claude: { appId: 1 } } }));
	});

	test("reuses fresh cache without network calls", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(() => {
			throw new Error("no network expected");
		});

		expect(await ensureToken("claude")).toBe(false);
	});

	test("discovers installationId via GET then POST when cache is stale and config lacks installationId", async () => {
		utimesSync(hostsFile, staleTime, staleTime);
		const calls = [];
		vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
			calls.push(`${init.method} ${url}`);
			expect(init.headers.Authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
			const body = url.endsWith("/app/installations") ? [{ id: 42 }] : { token: "ghs_test" };
			return new Response(JSON.stringify(body));
		});

		expect(await ensureToken("claude")).toBe(true);
		expect(calls).toEqual([
			"GET https://api.github.com/app/installations",
			"POST https://api.github.com/app/installations/42/access_tokens",
		]);
		expect(readFileSync(hostsFile, "utf8")).toMatch(/oauth_token: ghs_test\n {4}user: inrixia-claude\[bot\]/);
	});

	test("makes a single POST when stale cache has installationId in config", async () => {
		const calls = [];
		writeFileSync(botsConfig, JSON.stringify({ bots: { claude: { appId: 1, installationId: 42 } } }));
		utimesSync(hostsFile, staleTime, staleTime);
		vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
			calls.push(`${init.method} ${url}`);
			return new Response(JSON.stringify({ token: "ghs_test" }));
		});

		expect(await ensureToken("claude")).toBe(true);
		expect(calls).toEqual(["POST https://api.github.com/app/installations/42/access_tokens"]);
	});
});

describe("checkGh and checkPersonalGh", () => {
	beforeEach(() => {
		const cache = join(root, "cache", "claude");
		mkdirSync(cache, { recursive: true });
		writeFileSync(join(cache, "hosts.yml"), "github.com:\n    oauth_token: ghs_cached\n");
		vi.spyOn(globalThis, "fetch").mockImplementation(() => {
			throw new Error("no network expected");
		});
	});

	test.for([
		"git status",
		'git commit -m "wire gh hook"',
		"gh pr view 1",
		'$env:GH_CONFIG_DIR="C:\\Users\\me\\.cache\\agent-gh\\claude"; gh pr view 1',
	])("allows non-merge command: %s", async (cmd) => {
		expect(await checkGh(cmd, "claude")).toBeNull();
	});

	test.for([
		"gh pr merge 1 --squash",
		'"gh" pr merge 1',
		"gh -R o/r pr merge 1",
		"gh pr -R o/r merge 1",
		"gh api -X PUT repos/o/r/pulls/1/merge",
		'bash -c "gh pr merge 1"',
	])("asks before merge command: %s", async (cmd) => {
		expect(await checkGh(cmd, "claude")).toMatch(/merge/);
	});

	test.for([
		'GH_CONFIG_DIR="$APPDATA/GitHub CLI" gh pr view 1',
		'$env:GH_CONFIG_DIR="$env:APPDATA\\GitHub CLI"; gh pr view 1',
		"unset GH_CONFIG_DIR && gh pr view 1",
		"GH_TOKEN=x gh pr view 1",
	])("denies personal gh auth: %s", (cmd) => {
		expect(checkPersonalGh(cmd)).toMatch(/personal/);
	});

	test.for([
		'GH_CONFIG_DIR="C:/x/.cache/agent-gh/claude" gh pr view 1',
		"echo GH_TOKEN",
		'gh pr create --body "Document GITHUB_TOKEN"',
	])("allows bot gh config or non-gh mention: %s", (cmd) => {
		expect(checkPersonalGh(cmd)).toBeNull();
	});

	test("recognizes bot GH_CONFIG_DIR and extracts gh invocations", () => {
		const geminiCmd = '$env:GH_CONFIG_DIR="C:\\x\\agent-gh\\gemini"; gh pr view 1';

		expect(hasBotGhConfigDir(geminiCmd)).toBe(true);
		expect(hasBotGhConfigDir('gh pr create --body "GH_CONFIG_DIR=agent-gh"')).toBe(false);
		expect(ghInvocations(geminiCmd)).toEqual([["pr", "view", "1"]]);
	});

	test("ignores gh when it is an argument to another command", () => {
		expect(ghInvocations("rg gh src")).toEqual([]);
	});

	test("stops scanning outer shell words after sh -c", () => {
		expect(ghInvocations('sh -c "gh pr view 1" gh pr view 2')).toEqual([["pr", "view", "1"]]);
	});
});

describe("git credential helper", () => {
	let credCache;
	let fallbackScript;
	let fallbackMarker;

	const credFill = (input, extra = {}) =>
		execFileSync("git", ["credential", "fill"], {
			input,
			encoding: "utf8",
			env: { ...process.env, AGENT_CRED_FALLBACK: fallbackScript, ...extra },
		});

	beforeAll(() => {
		credCache = join(root, "cred-cache");
		mkdirSync(join(credCache, "claude"), { recursive: true });
		mkdirSync(join(credCache, "gemini"), { recursive: true });
		writeFileSync(join(credCache, "claude", "hosts.yml"), "github.com:\n    oauth_token: ghs_cached\n");
		writeFileSync(join(credCache, "gemini", "hosts.yml"), "github.com:\n    oauth_token: ghs_gemini\n");

		fallbackScript = join(root, "fallback.sh").replace(/\\/g, "/");
		fallbackMarker = join(root, "fallback.called").replace(/\\/g, "/");
		writeFileSync(
			fallbackScript,
			`#!/bin/sh\n[ -n "$CRED_MARKER" ] && echo called >> "$CRED_MARKER"\n[ "$1" = get ] && printf 'username=human\\npassword=hpw\\n'\n`,
		);
	});

	test("authenticates claude on github.com case-insensitively", () => {
		const out = credFill("protocol=https\nhost=github.com\n\n", { CLAUDECODE: "1", AGENT_GH_CACHE_DIR: credCache });
		expect(out).toMatch(/^username=x-access-token$/m);
		expect(out).toMatch(/^password=ghs_cached$/m);

		const upperOut = credFill("protocol=https\nhost=GitHub.com\n\n", { CLAUDECODE: "1", AGENT_GH_CACHE_DIR: credCache });
		expect(upperOut).toMatch(/^password=ghs_cached$/m);
	});

	test("authenticates gemini on github.com", () => {
		const out = credFill("protocol=https\nhost=github.com\n\n", { ANTIGRAVITY_AGENT: "1", AGENT_GH_CACHE_DIR: credCache });

		expect(out).toMatch(/^password=ghs_gemini$/m);
	});

	test("fails without falling back or leaking password when bot token refresh fails", () => {
		const staleCache = join(root, "stale-cache");
		mkdirSync(join(staleCache, "claude"), { recursive: true });
		const staleHosts = join(staleCache, "claude", "hosts.yml");
		writeFileSync(staleHosts, "github.com:\n    oauth_token: ghs_old\n");
		const staleTime = new Date(Date.now() - 55 * 60_000);
		utimesSync(staleHosts, staleTime, staleTime);

		const result = spawnSync("git", ["credential", "fill"], {
			input: "protocol=https\nhost=github.com\n\n",
			encoding: "utf8",
			timeout: 5000,
			env: {
				...process.env,
				CLAUDECODE: "1",
				GIT_TERMINAL_PROMPT: "0",
				AGENT_GH_CACHE_DIR: staleCache,
				GH_AGENT_BOTS_DIR: join(root, "missing-bots"),
				AGENT_CRED_FALLBACK: fallbackScript,
			},
		});

		expect(result.status).not.toBe(0);
		expect(result.stdout ?? "").not.toMatch(/password=/);
	});

	test("falls back to personal helper for human sessions", () => {
		expect(credFill("protocol=https\nhost=github.com\n\n")).toMatch(/^password=hpw$/m);
	});

	test("ignores removed AGENT_GIT_AS_USER escape hatch", () => {
		const out = credFill("protocol=https\nhost=github.com\n\n", {
			CLAUDECODE: "1",
			AGENT_GIT_AS_USER: "1",
			AGENT_GH_CACHE_DIR: credCache,
		});

		expect(out).toMatch(/^password=ghs_cached$/m);
	});

	test("passes non-github hosts through to fallback", () => {
		expect(credFill("protocol=https\nhost=example.com\n\n", { CLAUDECODE: "1" })).toMatch(/^password=hpw$/m);
	});

	test("does not pass github.com credential approve to fallback for agents", () => {
		execFileSync("git", ["credential", "approve"], {
			input: "protocol=https\nhost=github.com\nusername=x-access-token\npassword=ghs_cached\n\n",
			env: { ...process.env, CLAUDECODE: "1", AGENT_CRED_FALLBACK: fallbackScript, CRED_MARKER: fallbackMarker },
		});

		expect(existsSync(fallbackMarker)).toBe(false);
	});
});
