/** Prints a Claude Code PreToolUse permission decision ("deny" | "ask") with its reason. */
export const preToolUseDecision = (permissionDecision, reason) =>
	console.log(
		JSON.stringify({
			hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason: reason },
		}),
	);
