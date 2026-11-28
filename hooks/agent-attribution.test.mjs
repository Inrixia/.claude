// node hooks/agent-attribution.test.mjs: real commits through the config hook, token cache without network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

delete process.env.CLAUDECODE;
delete process.env.ANTIGRAVITY_AGENT;

const root = mkdtempSync(join(tmpdir(), "agent-attr-"));
const hookScript = fileURLToPath(new URL("../git-hooks/agent-trailers.sh", import.meta.url)).replace(/\\/g, "/");
const credScript = fileURLToPath(new URL("../git-hooks/credential.sh", import.meta.url)).replace(/\\/g, "/");
const gitConfig = join(root, "gitconfig");
writeFileSync(
	gitConfig,
	`[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n` +
		`[hook "agent-trailers"]\n\tcommand = sh \\"${hookScript}\\"\n\tevent = prepare-commit-msg\n` +
		`[credential]\n\thelper =\n\thelper = !sh \\"${credScript}\\"\n`,
);
Object.assign(process.env, {
	GIT_CONFIG_GLOBAL: gitConfig,
	GIT_CONFIG_NOSYSTEM: "1",
	GH_AGENT_BOTS_DIR: join(root, "bots"),
	AGENT_GH_CACHE_DIR: join(root, "cache"),
});
const { BOT_GH_CONFIG_DIR, checkGh, checkPersonalGh, ensureToken, ghInvocations } = await import("./agent-gh-token.mjs");

const CLAUDE_TRAILER = "Co-authored-by: inrixia-claude[bot] <362196009+inrixia-claude[bot]@users.noreply.github.com>";
const GEMINI_TRAILER = "Co-authored-by: inrixia-gemini[bot] <362196702+inrixia-gemini[bot]@users.noreply.github.com>";

const repo = join(root, "repo");
const gitEnv = (env, ...args) =>
	execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env: env ? { ...process.env, ...env } : process.env });
const git = (...args) => gitEnv(null, ...args);
const lastMsg = () => git("log", "-1", "--format=%B");
const count = (s, sub) => s.split(sub).length - 1;

try {
	execFileSync("git", ["init", "-q", repo]);
	writeFileSync(join(repo, "init.txt"), "init\n");
	git("add", ".");
	git("commit", "-qm", "init");

	// CLAUDECODE=1 -> exactly one claude trailer
	writeFileSync(join(repo, "a.txt"), "a\n");
	git("add", "a.txt");
	gitEnv({ CLAUDECODE: "1" }, "commit", "-qm", "claude change");
	assert.equal(count(lastMsg(), CLAUDE_TRAILER), 1);
	assert.equal(count(lastMsg(), "Co-authored-by"), 1);

	// agent --amend of commit that already has trailer -> still one
	gitEnv({ CLAUDECODE: "1" }, "commit", "-q", "--amend", "-m", `claude change\n\n${CLAUDE_TRAILER}`);
	assert.equal(count(lastMsg(), CLAUDE_TRAILER), 1);

	// ANTIGRAVITY_AGENT=1 -> exactly one gemini trailer
	writeFileSync(join(repo, "g.txt"), "g\n");
	git("add", "g.txt");
	gitEnv({ ANTIGRAVITY_AGENT: "1" }, "commit", "-qm", "gemini change");
	assert.equal(count(lastMsg(), GEMINI_TRAILER), 1);
	assert.equal(count(lastMsg(), "Co-authored-by"), 1);

	// neither -> no Co-authored-by
	writeFileSync(join(repo, "b.txt"), "b\n");
	git("add", "b.txt");
	git("commit", "-qm", "human change");
	assert.equal(count(lastMsg(), "Co-authored-by"), 0);

	// repo-local core.hooksPath (husky): config hook still runs, repo hook too
	mkdirSync(join(repo, ".husky"));
	writeFileSync(join(repo, ".husky", "prepare-commit-msg"), '#!/bin/sh\necho "husky ran" >> "$1"\n');
	git("config", "core.hooksPath", ".husky");
	writeFileSync(join(repo, "c.txt"), "c\n");
	git("add", "c.txt");
	gitEnv({ ANTIGRAVITY_AGENT: "1" }, "commit", "-qm", "with husky");
	assert.match(lastMsg(), /husky ran/);
	assert.equal(count(lastMsg(), GEMINI_TRAILER), 1);
	git("config", "--unset", "core.hooksPath");

	// CLAUDECODE=1 git rebase of human commits -> human commits get no trailer
	writeFileSync(join(repo, "h.txt"), "h\n");
	git("add", "h.txt");
	git("commit", "-qm", "human before rebase");
	gitEnv({ CLAUDECODE: "1" }, "rebase", "-f", "HEAD~1");
	assert.equal(count(lastMsg(), "Co-authored-by"), 0);

	// CLAUDECODE=1 cherry-pick of a human commit -> no trailer
	git("checkout", "-qb", "side", "HEAD~1");
	writeFileSync(join(repo, "cp.txt"), "cp\n");
	git("add", "cp.txt");
	git("commit", "-qm", "human for cherry-pick");
	git("checkout", "-q", "main");
	gitEnv({ CLAUDECODE: "1" }, "cherry-pick", "side");
	assert.equal(count(lastMsg(), "Co-authored-by"), 0);

	// CLAUDECODE=1 conflicted merge resolved with `git commit -m` -> no trailer
	writeFileSync(join(repo, "m.txt"), "base\n");
	git("add", "m.txt");
	git("commit", "-qm", "merge base");
	git("checkout", "-qb", "conflict");
	writeFileSync(join(repo, "m.txt"), "theirs\n");
	git("commit", "-qam", "theirs");
	git("checkout", "-q", "main");
	writeFileSync(join(repo, "m.txt"), "ours\n");
	git("commit", "-qam", "ours");
	assert.throws(() => git("merge", "conflict"));
	writeFileSync(join(repo, "m.txt"), "resolved\n");
	git("add", "m.txt");
	gitEnv({ CLAUDECODE: "1" }, "commit", "-qm", "resolve conflict");
	assert.equal(count(lastMsg(), "Co-authored-by"), 0);

	// token: fresh cache is reused without network
	const cache = join(root, "cache", "claude");
	const hostsFile = join(cache, "hosts.yml");
	mkdirSync(cache, { recursive: true });
	writeFileSync(hostsFile, "github.com:\n    oauth_token: ghs_cached\n");
	globalThis.fetch = () => assert.fail("no network expected");
	assert.equal(await ensureToken("claude"), false);

	// token: stale cache without installationId does GET then POST
	const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	mkdirSync(join(root, "bots"));
	writeFileSync(join(root, "bots", "claude.pem"), privateKey.export({ type: "pkcs8", format: "pem" }));
	writeFileSync(join(root, "bots", "config.json"), JSON.stringify({ bots: { claude: { appId: 1 } } }));
	const stale = new Date(Date.now() - 55 * 60_000);
	utimesSync(hostsFile, stale, stale);
	const calls = [];
	globalThis.fetch = async (url, init) => {
		calls.push(`${init.method} ${url}`);
		assert.match(init.headers.Authorization, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
		const body = url.endsWith("/app/installations") ? [{ id: 42 }] : { token: "ghs_test" };
		return new Response(JSON.stringify(body));
	};
	assert.equal(await ensureToken("claude"), true);
	assert.deepEqual(calls, [
		"GET https://api.github.com/app/installations",
		"POST https://api.github.com/app/installations/42/access_tokens",
	]);
	assert.match(readFileSync(hostsFile, "utf8"), /oauth_token: ghs_test\n {4}user: inrixia-claude\[bot\]/);

	// token: stale cache with installationId in config makes a single POST call
	calls.length = 0;
	writeFileSync(join(root, "bots", "config.json"), JSON.stringify({ bots: { claude: { appId: 1, installationId: 42 } } }));
	utimesSync(hostsFile, stale, stale);
	assert.equal(await ensureToken("claude"), true);
	assert.deepEqual(calls, ["POST https://api.github.com/app/installations/42/access_tokens"]);

	// checkGh decisions (cache now fresh, no network)
	globalThis.fetch = () => assert.fail("no network expected");
	assert.equal(await checkGh("git status", "claude"), null);
	assert.equal(await checkGh('git commit -m "wire gh hook"', "claude"), null);
	assert.equal(await checkGh("gh pr view 1", "claude"), null);
	assert.match(await checkGh("gh pr merge 1 --squash", "claude"), /merge/);
	assert.match(await checkGh('"gh" pr merge 1', "claude"), /merge/);
	assert.match(await checkGh("gh -R o/r pr merge 1", "claude"), /merge/);
	assert.match(await checkGh("gh api -X PUT repos/o/r/pulls/1/merge", "claude"), /merge/);
	assert.match(await checkGh('bash -c "gh pr merge 1"', "claude"), /merge/);
	assert.match(checkPersonalGh('GH_CONFIG_DIR="$APPDATA/GitHub CLI" gh pr view 1'), /personal/);
	assert.match(checkPersonalGh('$env:GH_CONFIG_DIR="$env:APPDATA\\GitHub CLI"; gh pr view 1'), /personal/);
	assert.match(checkPersonalGh("unset GH_CONFIG_DIR && gh pr view 1"), /personal/);
	assert.match(checkPersonalGh("GH_TOKEN=x gh pr view 1"), /personal/);
	assert.equal(checkPersonalGh('GH_CONFIG_DIR="C:/x/.cache/agent-gh/claude" gh pr view 1'), null);
	assert.equal(checkPersonalGh("echo GH_TOKEN"), null);
	assert.equal(await checkGh('$env:GH_CONFIG_DIR="C:\\Users\\me\\.cache\\agent-gh\\claude"; gh pr view 1', "claude"), null);

	const geminiCmd = '$env:GH_CONFIG_DIR="C:\\x\\agent-gh\\gemini"; gh pr view 1';
	assert.equal(BOT_GH_CONFIG_DIR.test(geminiCmd), true);
	assert.deepEqual(ghInvocations(geminiCmd), [["pr", "view", "1"]]);

	// git credential helper
	const credCache = join(root, "cred-cache");
	mkdirSync(join(credCache, "claude"), { recursive: true });
	writeFileSync(join(credCache, "claude", "hosts.yml"), "github.com:\n    oauth_token: ghs_cached\n");
	const fallbackScript = join(root, "fallback.sh").replace(/\\/g, "/");
	const fallbackMarker = join(root, "fallback.called").replace(/\\/g, "/");
	writeFileSync(
		fallbackScript,
		`#!/bin/sh\n[ -n "$CRED_MARKER" ] && echo called >> "$CRED_MARKER"\n[ "$1" = get ] && printf 'username=human\\npassword=hpw\\n'\n`,
	);
	const credFill = (input, extra = {}) =>
		execFileSync("git", ["credential", "fill"], {
			input,
			encoding: "utf8",
			env: { ...process.env, AGENT_CRED_FALLBACK: fallbackScript, ...extra },
		});

	const botOut = credFill("protocol=https\nhost=github.com\n\n", { CLAUDECODE: "1", AGENT_GH_CACHE_DIR: credCache });
	assert.match(botOut, /^username=x-access-token$/m);
	assert.match(botOut, /^password=ghs_cached$/m);
	assert.match(
		credFill("protocol=https\nhost=GitHub.com\n\n", { CLAUDECODE: "1", AGENT_GH_CACHE_DIR: credCache }),
		/^password=ghs_cached$/m,
	);

	mkdirSync(join(credCache, "gemini"), { recursive: true });
	writeFileSync(join(credCache, "gemini", "hosts.yml"), "github.com:\n    oauth_token: ghs_gemini\n");
	assert.match(
		credFill("protocol=https\nhost=github.com\n\n", { ANTIGRAVITY_AGENT: "1", AGENT_GH_CACHE_DIR: credCache }),
		/^password=ghs_gemini$/m,
	);

	const staleCache = join(root, "stale-cache");
	mkdirSync(join(staleCache, "claude"), { recursive: true });
	const staleHosts = join(staleCache, "claude", "hosts.yml");
	writeFileSync(staleHosts, "github.com:\n    oauth_token: ghs_old\n");
	utimesSync(staleHosts, stale, stale);
	assert.throws(
		() =>
			execFileSync("git", ["credential", "fill"], {
				input: "protocol=https\nhost=github.com\n\n",
				encoding: "utf8",
				timeout: 5000,
				stdio: ["pipe", "pipe", "pipe"],
				env: {
					...process.env,
					CLAUDECODE: "1",
					GIT_TERMINAL_PROMPT: "0",
					AGENT_GH_CACHE_DIR: staleCache,
					GH_AGENT_BOTS_DIR: join(root, "missing-bots"),
					AGENT_CRED_FALLBACK: fallbackScript,
				},
			}),
		(err) => {
			assert.notEqual(err.status, 0);
			assert.doesNotMatch(err.stdout ?? "", /password=/);
			return true;
		},
	);

	assert.match(credFill("protocol=https\nhost=github.com\n\n"), /^password=hpw$/m);
	// The removed AGENT_GIT_AS_USER escape hatch no longer reaches the user's credentials
	assert.match(
		credFill("protocol=https\nhost=github.com\n\n", { CLAUDECODE: "1", AGENT_GIT_AS_USER: "1", AGENT_GH_CACHE_DIR: credCache }),
		/^password=ghs_cached$/m,
	);
	assert.match(credFill("protocol=https\nhost=example.com\n\n", { CLAUDECODE: "1" }), /^password=hpw$/m);

	execFileSync("git", ["credential", "approve"], {
		input: "protocol=https\nhost=github.com\nusername=x-access-token\npassword=ghs_cached\n\n",
		env: { ...process.env, CLAUDECODE: "1", AGENT_CRED_FALLBACK: fallbackScript, CRED_MARKER: fallbackMarker },
	});
	assert.equal(existsSync(fallbackMarker), false);

	console.log("agent-attribution: all passed");
} finally {
	rmSync(root, { recursive: true, force: true });
}
