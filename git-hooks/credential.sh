#!/bin/sh
# Routes agent git HTTPS github.com credentials to the bot; AGENT_CRED_FALLBACK is a test seam only.
# Agents never get the user's github.com credentials: on a bot permission error they stop and report.
fallback() { if [ -n "$AGENT_CRED_FALLBACK" ]; then exec "$AGENT_CRED_FALLBACK" "$@"; else exec git credential-manager "$@"; fi; }
if [ -n "$CLAUDECODE" ]; then agent=claude
elif [ -n "$ANTIGRAVITY_AGENT" ]; then agent=gemini
else fallback "$@"
fi
input=$(tr -d '\r')
if ! printf '%s\n' "$input" | grep -qix 'protocol=https' || ! printf '%s\n' "$input" | grep -qixE 'host=github\.com(:443)?'; then
	printf '%s\n\n' "$input" | fallback "$@"; exit $?
fi
case "$1" in
	get) node "$(dirname "$0")/../hooks/agent-gh-token.mjs" credential "$agent" || printf 'quit=1\n' ;;
	store|erase) exit 0 ;;
esac
