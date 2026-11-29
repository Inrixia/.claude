import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Nearest directory at or above dir containing marker, else null. dir need not exist. */
export function findUp(dir, marker) {
	for (let d = resolve(dir); ; d = dirname(d)) {
		if (existsSync(join(d, marker))) return d;
		if (dirname(d) === d) return null;
	}
}
