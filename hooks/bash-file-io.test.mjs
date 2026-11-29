import { describe, expect, test } from "vitest";
import { checkShellFileIo } from "./bash-file-io.mjs";

const DENIED = [
	"cat src/index.ts",
	'cat "a b.txt"',
	"cat package.json | jq .version",
	"cd src && cat a.ts",
	"cat < a.ts",
	"Get-Content src/a.ts",
	"gc src/a.ts",
	"type src/a.ts",
	"Set-Content out.txt 'hi'",
	"Out-File out.txt",
	'Write-Output "x" > out.txt',
	"head -n 50 src/a.ts",
	"tail -100 log.txt",
	"sed -n '10,40p' src/a.ts",
	"sed -ne '10,40p' src/a.ts",
	"sed -i 's/a/b/' src/a.ts",
	"perl -pi -e 's/a/b/' x.ts",
	"cat > out.ts <<'EOF'\nconst a = 1;\nEOF",
	'echo "x" >> .gitignore',
	"python -c \"print(open('a.txt').read())\"",
	"python - <<'EOF'\nfrom pathlib import Path\nPath('a').write_text('x')\nEOF",
	"node -e \"require('fs').writeFileSync('a','b')\"",
];

const ALLOWED = [
	"orca terminal read 1",
	"git log --oneline | head -20",
	"rg -n foo src | head",
	"npm test 2>&1 | tail -n 30",
	"cat <<'EOF' | gh pr create --body-file -\nbody text; cat x\nEOF",
	"echo hello",
	"echo $PATH",
	"echo x > /dev/null",
	"echo x > $null",
	"echo done 2>&1",
	"node -p 'require(\"os\").tmpdir()'",
	"python script.py",
	"rg -l foo | xargs sed -i 's/foo/bar/'",
	"sed -i 's/a/b/' src/*.ts",
	"jq .version package.json",
	"ls -la && wc -l src/a.ts",
	"git diff | sed 's/^/  /'",
	"npm run build > build.log 2>&1",
	"FOO=1 npm test",
];

describe("bash-file-io", () => {
	test.for(DENIED)("denies shell file I/O: %s", (cmd) => {
		expect(checkShellFileIo(cmd)).toBeTruthy();
	});

	test.for(ALLOWED)("allows non-file-I/O command: %s", (cmd) => {
		expect(checkShellFileIo(cmd)).toBeNull();
	});

	test("uses agent-specific tool hints", () => {
		expect(checkShellFileIo("cat a.ts", "claude")).toMatch(/Read tool/);
		expect(checkShellFileIo("cat a.ts", "gemini")).toMatch(/view_file/);
	});
});
