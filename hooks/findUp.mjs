import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Nearest directory at or above dir containing marker, else null. dir need not exist. */
export const findUp = (dir, marker) => {
	for (let current = resolve(dir); ; current = dirname(current)) {
		if (existsSync(join(current, marker))) return current;
		if (dirname(current) === current) return null;
	}
};
