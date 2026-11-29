#!/usr/bin/env node
// Starts Orca workers from role presets on the lowest eligible tier with quota, preferring pools other than the coordinator's own.
//   odel status [--self <pool>] [--avoid <pool>]...
//   odel <role> [--agent <id> --model <id>] [--effort <level>] [--worktree <selector>] [--self <pool>] [--avoid <pool>]... [--dry] <spec.md>... [-- <extra worker-start flags>]
//   odel exhausted <pool> [--until <ISO>] | --clear
//   odel approve <pool>
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { APPROVAL_WINDOW_MS, DEFAULT_EXHAUSTED_MS, eligibleModels, pickCandidate, poolHealth, poolOf, skipReason } from "./pick.mjs";
import presets from "./presets.json" with { type: "json" };
import { readState, updateState } from "./state.mjs";

export const MAX_PARALLEL_STARTS = 4;
const ORCA = process.env.ORCA_CLI_COMMAND ?? "orca";
const APPROVAL_POOL = "claude-code";
const VALUE_FLAGS = new Set(["agent", "model", "effort", "self", "until", "worktree", "avoid"]);
const REPEATABLE_FLAGS = new Set(["avoid"]);
const BOOLEAN_FLAGS = new Set(["dry", "clear"]);
const POOL_IDS = presets.pools.map((pool) => pool.id);
const USAGE = `usage:
  odel status [--self <pool>] [--avoid <pool>]...
  odel <${Object.keys(presets.roles).join("|")}> [--agent <id> --model <id>] [--effort <level>] [--worktree <selector>] [--self <pool>] [--avoid <pool>]... [--dry] <spec.md>... [-- <extra worker-start flags>]
  odel exhausted <pool> [--until <ISO>] | --clear
  odel approve <pool>`;

export const parseArgs = (argv) => {
	const parsed = { command: undefined, flags: {}, positionals: [], extra: [] };
	const separator = argv.indexOf("--");
	const own = separator < 0 ? argv : argv.slice(0, separator);
	parsed.extra = separator < 0 ? [] : argv.slice(separator + 1);

	for (let i = 0; i < own.length; i++) {
		const arg = own[i];
		const flag = arg.startsWith("--") ? arg.slice(2) : undefined;
		if (flag && VALUE_FLAGS.has(flag)) {
			const value = own[++i];
			if (value == null || value.startsWith("--")) throw new Error(`${arg} needs a value`);
			if (REPEATABLE_FLAGS.has(flag)) (parsed.flags[flag] ??= []).push(value);
			else parsed.flags[flag] = value;
		} else if (flag && BOOLEAN_FLAGS.has(flag)) parsed.flags[flag] = true;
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

/** Problem with a role start's arguments (exit 2), or undefined when they are usable. */
export const roleArgsProblem = ({ flags, positionals: specPaths }) => {
	if (specPaths.length === 0) return "no spec paths given";
	if (flags.agent && !flags.model) return "--agent needs --model";

	const names = specPaths.map(specName);
	const duplicate = names.find((name, i) => names.indexOf(name) !== i);
	if (duplicate) return `two specs resolve to the worker name "${duplicate}"; rename one`;
};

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
export const orcaJson = (...args) => {
	const command = `${ORCA} ${args.join(" ")}`;
	const { stdout, stderr, status, error } = spawnSync(ORCA, [...args, "--json"], { encoding: "utf8" });
	if (error) throw new Error(`run ${command}`, { cause: error });

	const text = stderr.trim() || stdout.trim();
	if (status !== 0) throw new Error(`${command} exited ${status}: ${text}`);

	let response;
	try {
		response = JSON.parse(stdout);
	} catch (cause) {
		throw new Error(`${command} printed non-JSON output: ${text}`, { cause });
	}
	if (!response.ok) throw new Error(`${command} failed: ${text}`);
	return response.result;
};

const loadLiveContext = ({ flags, role }) => {
	const installedAgents = orcaJson("agent", "installed").agents.map((agent) => agent.id);
	const { rateLimits } = orcaJson("account", "list");
	const { agyQuota, exhausted } = readState();
	const now = new Date();

	const health = new Map(presets.pools.map((pool) => [pool.id, poolHealth(pool, { rateLimits, agyQuota, exhausted, now })]));
	return {
		tiers: presets.tiers,
		models: presets.models,
		pools: presets.pools,
		installedAgents,
		selfPool: detectSelfPool(flags, process.env),
		avoidPools: flags.avoid ?? [],
		effort: flags.effort,
		health,
		role,
	};
};

export const detectSelfPool = (flags, env) => {
	if (flags.self) return flags.self;
	if (env.CLAUDECODE) return "claude-code";
	if (env.ANTIGRAVITY_AGENT) return "agy-gemini";
};

const ageText = (iso, now) => `${Math.floor((now - new Date(iso)) / 60_000)}m ago`;

export const printStatus = (context, now = new Date()) => {
	const { selfPool, avoidPools = [], pools, models, health, installedAgents } = context;
	const { approvals = {} } = readState();
	console.log(`coordinator pool: ${selfPool ?? "unknown"}`);

	for (const pool of pools) {
		const installed = installedAgents.includes(pool.agent) ? "installed" : "not installed";
		const marks = [
			pool.id === selfPool && "self",
			avoidPools.includes(pool.id) && "avoid",
			approvals[pool.id] && `approved ${ageText(approvals[pool.id], now)}`,
		].filter(Boolean);
		const markText = marks.length ? ` [${marks.join(", ")}]` : "";
		console.log(`pool ${pool.id} (${pool.agent} ${installed})${markText}: ${health.get(pool.id).summary}`);

		const poolModels = models.filter((model) => poolOf(pools, model) === pool.id);
		if (poolModels.length) console.log(`  models: ${poolModels.map((m) => `${m.model}(${m.tier})`).join(", ")}`);
	}

	for (const [roleName, role] of Object.entries(presets.roles)) {
		const picked = pickCandidate(role, context);
		const pickedText = picked ? `${formatCandidate(picked.candidate)}${picked.isLastResort ? " [last resort pool]" : ""}` : "none available";
		console.log(`role ${roleName} (${role.tier}, ${role.effort ?? "default effort"}): ${pickedText}`);
	}
};

const resolveCandidate = (roleName, role, flags) => {
	if (flags.model) return { agent: flags.agent ?? "antigravity", model: flags.model, effort: flags.effort };

	const context = loadLiveContext({ flags, role });
	const picked = pickCandidate(role, context);
	if (picked) return picked.candidate;

	const reasons = eligibleModels(role, context).map((m) => `  ${m.agent}/${m.model}: ${skipReason(m, context)}`);
	throw new Error(`no model available for ${roleName} (tier ${role.tier})\n${reasons.join("\n")}`);
};

const requireApproval = (candidate) => {
	const pool = poolOf(presets.pools, candidate);
	if (pool !== APPROVAL_POOL) return;

	const approvedAt = readState().approvals?.[pool];
	if (approvedAt && Date.now() - new Date(approvedAt) < APPROVAL_WINDOW_MS) return;
	throw new Error(`${pool} workers need user approval: ask the user, then run \`odel approve ${pool}\``);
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
	if (!flags.dry) requireApproval(candidate);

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

const requirePool = (pool) => {
	if (!POOL_IDS.includes(pool)) throw new Error(`unknown pool "${pool}"; valid pools: ${POOL_IDS.join(", ")}`);
};

const markExhausted = ({ flags, positionals: [pool] }) => {
	requirePool(pool);
	if (flags.until && Number.isNaN(Date.parse(flags.until))) throw new Error(`--until "${flags.until}" is not a date`);

	const until = flags.until ? new Date(flags.until) : new Date(Date.now() + DEFAULT_EXHAUSTED_MS);
	updateState((state) => {
		if (flags.clear) delete state.exhausted[pool];
		else state.exhausted[pool] = until.toISOString();
	});
};

const approve = ({ positionals: [pool] }) => {
	requirePool(pool);
	updateState((state) => {
		state.approvals = { ...state.approvals, [pool]: new Date().toISOString() };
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
		const context = loadLiveContext({ flags });
		printStatus(context);
		return 0;
	}
	if (command === "exhausted") {
		markExhausted(parsed);
		return 0;
	}
	if (command === "approve") {
		approve(parsed);
		return 0;
	}
	if (Object.hasOwn(presets.roles, command)) {
		const problem = roleArgsProblem(parsed);
		if (problem) {
			console.error(`${problem}\n${USAGE}`);
			return 2;
		}
		return startRole(command, parsed);
	}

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
