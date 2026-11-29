#!/usr/bin/env node
// Starts Orca workers from role presets on the cheapest available model outside the coordinator's own quota pool.
//   odel status [--self <pool>]
//   odel <role> [--agent <id>] [--model <id>] [--effort <level>] [--worktree <selector>] [--self <pool>] [--dry] <spec.md>... [-- <extra worker-start flags>]
//   odel exhausted <pool> [--until <ISO>] | --clear
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pickCandidate, poolHealth, skipReason } from "./pick.mjs";
import presets from "./presets.json" with { type: "json" };
import { readState, updateState } from "./state.mjs";

export const MAX_PARALLEL_STARTS = 4;
const ORCA = process.env.ORCA_CLI_COMMAND ?? "orca";
const VALUE_FLAGS = new Set(["agent", "model", "effort", "self", "until", "worktree"]);
const BOOLEAN_FLAGS = new Set(["dry", "clear"]);
const USAGE = `usage:
  odel status [--self <pool>]
  odel <${Object.keys(presets.roles).join("|")}> [--agent <id>] [--model <id>] [--effort <level>] [--worktree <selector>] [--self <pool>] [--dry] <spec.md>... [-- <extra worker-start flags>]
  odel exhausted <pool> [--until <ISO>] | --clear`;

export const parseArgs = (argv) => {
	const parsed = { command: undefined, flags: {}, positionals: [], extra: [] };
	const separator = argv.indexOf("--");
	const own = separator < 0 ? argv : argv.slice(0, separator);
	parsed.extra = separator < 0 ? [] : argv.slice(separator + 1);

	for (let i = 0; i < own.length; i++) {
		const arg = own[i];
		const flag = arg.startsWith("--") ? arg.slice(2) : undefined;
		if (flag && VALUE_FLAGS.has(flag)) parsed.flags[flag] = own[++i];
		else if (flag && BOOLEAN_FLAGS.has(flag)) parsed.flags[flag] = true;
		else if (flag) throw new Error(`unknown flag ${arg}`);
		else parsed.positionals.push(arg);
	}

	[parsed.command, ...parsed.positionals] = parsed.positionals;
	return parsed;
};

export const specName = (specPath) =>
	basename(specPath, ".md")
		.replace(/^orca-spec-/, "")
		.replace(/[^A-Za-z0-9-]/g, "-");

export const composeSpec = (spec, role) => `${spec}\n\n---\n${role.rules}\n${presets.contract}\n`;

export const workerStartArgs = ({ roleName, worktree, candidate, name, specFile, extra }) => [
	"orchestration",
	"worker-start",
	"--environment",
	"local",
	"--agent",
	candidate.agent,
	"--model",
	candidate.model,
	...(candidate.effort ? ["--effort", candidate.effort] : []),
	"--worktree",
	worktree,
	"--task-title",
	`${roleName}: ${name}`,
	"--spec-file",
	specFile,
	...(worktree === "new-child" ? ["--name", name] : []),
	...extra,
];

export const formatCandidate = ({ agent, model, effort }) => `${agent}/${model}${effort ? `:${effort}` : ""}`;

// orca is a native executable on Windows, so argv is passed without a shell and spec paths keep their quoting.
const orcaJson = (...args) => {
	const { stdout, stderr, error } = spawnSync(ORCA, [...args, "--json"], { encoding: "utf8" });
	if (error) throw new Error(`run ${ORCA} ${args.join(" ")}`, { cause: error });

	const response = JSON.parse(stdout);
	if (!response.ok) throw new Error(`${ORCA} ${args.join(" ")}: ${stderr || stdout}`);
	return response.result;
};

const loadLiveContext = (selfPool) => {
	const installedAgents = orcaJson("agent", "installed").agents.map((agent) => agent.id);
	const { rateLimits } = orcaJson("account", "list");
	const { agyQuota, exhausted } = readState();
	const now = new Date();

	const health = new Map(presets.pools.map((pool) => [pool.id, poolHealth(pool, { rateLimits, agyQuota, exhausted, now })]));
	return { pools: presets.pools, installedAgents, selfPool, health };
};

export const detectSelfPool = (flags, env) => {
	if (flags.self) return flags.self;
	if (env.CLAUDECODE) return "claude-code";
	if (env.ANTIGRAVITY_AGENT) return "agy-gemini";
};

export const printStatus = (context) => {
	console.log(`coordinator pool: ${context.selfPool ?? "unknown"}`);

	for (const pool of presets.pools) {
		const installed = context.installedAgents.includes(pool.agent) ? "installed" : "not installed";
		console.log(`pool ${pool.id} (${pool.agent} ${installed}): ${context.health.get(pool.id).summary}`);
	}

	for (const [roleName, role] of Object.entries(presets.roles)) {
		const picked = pickCandidate(role, context)?.candidate;
		const rest = role.candidates.filter((c) => c !== picked).map(formatCandidate);
		const pickedText = picked ? formatCandidate(picked) : "none available";
		console.log(`role ${roleName}: ${pickedText}${rest.length ? ` (also: ${rest.join(", ")})` : ""}`);
	}
};

const resolveCandidate = (roleName, role, flags) => {
	if (flags.model) return { agent: flags.agent ?? "antigravity", model: flags.model, effort: flags.effort };

	const context = loadLiveContext(detectSelfPool(flags, process.env));
	const picked = pickCandidate(role, context);
	if (picked) return picked.candidate;

	const reasons = role.candidates.map((c) => `  ${formatCandidate(c)}: ${skipReason(c, context)}`);
	throw new Error(`no candidate available for ${roleName}\n${reasons.join("\n")}`);
};

const runOrca = (args) =>
	new Promise((resolve) => {
		const child = spawn(ORCA, args, { windowsHide: true });
		let output = "";
		child.stdout.on("data", (chunk) => (output += chunk));
		child.stderr.on("data", (chunk) => (output += chunk));
		child.on("error", (error) => resolve({ code: 1, output: `${ORCA}: ${error.message}\n` }));
		child.on("close", (code) => resolve({ code: code ?? 1, output }));
	});

const mapLimit = async (items, limit, fn) => {
	const results = [];
	let next = 0;
	const lane = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await fn(items[index]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
	return results;
};

const startRole = async (roleName, { flags, positionals: specPaths, extra }) => {
	const role = presets.roles[roleName];
	const candidate = resolveCandidate(roleName, role, flags);
	const worktree = flags.worktree ?? role.worktree;
	const tempDir = mkdtempSync(join(tmpdir(), "odel-"));

	let failed = false;
	const workers = [];
	for (const specPath of specPaths) {
		const name = specName(specPath);
		if (!existsSync(specPath)) {
			console.error(`== ${name} (missing spec ${specPath})`);
			failed = true;
			continue;
		}

		const specFile = join(tempDir, `${name}.md`);
		const composed = composeSpec(readFileSync(specPath, "utf8"), role);
		writeFileSync(specFile, composed);
		workers.push({ name, composed, args: workerStartArgs({ roleName, worktree, candidate, name, specFile, extra }) });
	}

	if (flags.dry) {
		for (const { name, args, composed } of workers) console.log(`== ${name}\n${ORCA} ${args.join(" ")}\n${composed}`);
		return failed ? 1 : 0;
	}

	const results = await mapLimit(workers, MAX_PARALLEL_STARTS, ({ args }) => runOrca(args));
	results.forEach(({ code, output }, i) => {
		console.log(`== ${workers[i].name} (exit ${code})\n${output}`);
		if (code !== 0) failed = true;
	});
	return failed ? 1 : 0;
};

const markExhausted = ({ flags, positionals: [pool] }) => {
	if (!pool) throw new Error("exhausted needs a pool id");
	updateState((state) => {
		if (flags.clear) delete state.exhausted[pool];
		else state.exhausted[pool] = flags.until ?? null;
	});
};

export const main = async (argv) => {
	let parsed;
	try {
		parsed = parseArgs(argv);
	} catch (error) {
		console.error(`${error.message}\n${USAGE}`);
		return 2;
	}

	const { command, flags } = parsed;
	if (command === "status") {
		printStatus(loadLiveContext(detectSelfPool(flags, process.env)));
		return 0;
	}
	if (command === "exhausted") {
		markExhausted(parsed);
		return 0;
	}
	if (Object.hasOwn(presets.roles, command)) return startRole(command, parsed);

	console.error(USAGE);
	return 2;
};

if (import.meta.main) {
	try {
		process.exitCode = await main(process.argv.slice(2));
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
