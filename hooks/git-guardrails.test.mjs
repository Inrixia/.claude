import { describe, expect, test } from "vitest";
import { check, checkPersonalGit, hasGitPush } from "./git-guardrails.mjs";

const ASK = [
	"git reset --hard",
	"git reset --hard HEAD~1",
	"git -C ../other reset --hard origin/main",
	"git --no-pager -c core.pager=cat reset --hard",
	"GIT_TRACE=1 git reset --hard",
	"cd repo && git reset --hard",
	"git status; git reset --hard",
	"/usr/bin/git reset --hard",
	"git.exe reset --hard",
	"git clean -f",
	"git clean -fdx",
	"git clean --force -d",
	"git checkout .",
	"git checkout -- .",
	'git checkout "."',
	"git checkout -f main",
	"git checkout --force main",
	"git restore .",
	"git restore --worktree .",
	"git restore -SW .",
	"git restore :/",
	"git switch --discard-changes main",
	"git switch -f main",
	"git switch -fc main",
	"git branch -D feature",
	"git branch -d -f feature",
	"git branch --delete --force feature",
	"git push --force",
	"git push -f origin main",
	"git push -uf origin main",
	"git push origin +main",
	"git push origin +HEAD:main",
	'bash -c "git reset --hard"',
	'bash -lc "git reset --hard"',
	"sh -c 'git push --force'",
	"echo $(git reset --hard)",
	"git fetch && git reset --hard @{u}",
	"git 2>&1 reset --hard",
];

const ALLOW = [
	"git status",
	"git reset",
	"git reset --soft HEAD~1",
	"git reset --keep HEAD~1",
	"git reset HEAD file.ts",
	"git clean -n",
	"git clean -fn",
	"git clean --dry-run -f",
	"git checkout main",
	"git checkout -b feature",
	"git checkout -- src/a.ts",
	"git restore --staged .",
	"git restore -S .",
	"git restore src/a.ts",
	"git switch main",
	"git switch -c feature",
	"git branch -d feature",
	"git branch -f feature HEAD~1",
	"git branch -m old new",
	"git push",
	"git push -u origin main",
	"git push --force-with-lease",
	"git push --force-with-lease=main:abc123 origin main",
	"git push --force-if-includes --force-with-lease",
	"git push --follow-tags",
	"git stash",
	'git commit -m "revert: git reset --hard was wrong"',
	"git commit -F - <<'EOF'\nfix: avoid git push --force\n\ngit reset --hard is bad\nEOF",
	'gh pr create --body "never git push -f"',
	"git log --grep=reset --hard-coded",
	"rg -n 'git reset --hard' docs",
	"echo git reset --hard",
];

const DENY_PERSONAL = [
	"git -c credential.helper= push",
	'git -c "credential.helper=manager" push',
	"git -ccredential.helper= push",
	"git --config-env credential.helper=HELPER push",
	"git --config-env=credential.helper=HELPER push",
	"git -c Credential.helper= push",
	"cd repo && git -C x -c credential.helper= fetch",
	"sh -c 'git -c credential.helper= fetch'",
	"git 2>&1 -c credential.helper= push",
];

const NOT_DENIED_PERSONAL = [
	"git push",
	"git -c user.name=x commit",
	'git commit -m "Deny git -c credential.* overrides"',
	"git commit -F - <<'EOF'\ngit -c credential.helper= push\nEOF",
	"rg -n 'git -c credential.' hooks",
];

describe("git-guardrails", () => {
	describe("check", () => {
		test.for(ASK)("asks confirmation for destructive command: %s", (cmd) => {
			expect(check(cmd)).toBeTruthy();
		});

		test.for(ALLOW)("allows safe command: %s", (cmd) => {
			expect(check(cmd)).toBeNull();
		});
	});

	describe("checkPersonalGit", () => {
		test.for(DENY_PERSONAL)("denies credential override: %s", (cmd) => {
			expect(checkPersonalGit(cmd)).toBeTruthy();
		});

		test.for([...ALLOW, ...NOT_DENIED_PERSONAL])("does not deny: %s", (cmd) => {
			expect(checkPersonalGit(cmd)).toBeNull();
		});
	});

	describe("hasGitPush", () => {
		test.for(["git push", "cd r && git push", "git -C d push", 'sh -c "git push origin main"'])(
			"detects git push: %s",
			(cmd) => {
				expect(hasGitPush(cmd)).toBe(true);
			},
		);

		test.for([
			"git status",
			"git commit -F - <<'EOF'\ngit push\nEOF",
			'gh pr create --body "run git push"',
		])("ignores non-push command: %s", (cmd) => {
			expect(hasGitPush(cmd)).toBe(false);
		});
	});
});
