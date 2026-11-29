// Session state shared by odel (exhausted pools) and agy-statusline (cached agy quota).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const stateDir = () => process.env.ORCHESTRATE_STATE_DIR ?? join(tmpdir(), "orca-orchestrate");
const stateFile = () => join(stateDir(), "state.json");

/** `exhausted` maps pool id to an ISO "until" time; `approvals` maps pool id to the ISO time the user approved it. */
export const readState = () => {
	try {
		return JSON.parse(readFileSync(stateFile(), "utf8"));
	} catch {
		return { exhausted: {} };
	}
};

/** Read, mutate in place, write atomically (temp file then rename). */
export const updateState = (mutate) => {
	const state = readState();
	mutate(state);

	mkdirSync(stateDir(), { recursive: true });
	const tempFile = `${stateFile()}.${process.pid}.tmp`;
	writeFileSync(tempFile, JSON.stringify(state));
	renameSync(tempFile, stateFile());
};
