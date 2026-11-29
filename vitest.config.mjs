import { defineConfig } from "vitest/config";
import thresholds from "./.github/coverage-thresholds.json" with { type: "json" };

export default defineConfig({
	test: {
		include: ["hooks/**/*.test.mjs", ".github/scripts/**/*.test.mjs", "skills/**/*.test.mjs"],
		coverage: {
			provider: "v8",
			include: ["hooks/**/*.mjs", ".github/scripts/**/*.mjs", "skills/**/scripts/*.mjs"],
			exclude: ["hooks/**/*.test.mjs", ".github/scripts/**/*.test.mjs", "skills/**/*.test.mjs"],
			reporter: ["text", "lcov", "json-summary"],
			reportsDirectory: "coverage",
			thresholds,
		},
	},
});
