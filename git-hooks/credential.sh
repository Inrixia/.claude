#!/bin/sh
# Routes agent git HTTPS github.com credentials to the bot; AGENT_CRED_FALLBACK is a test seam only.
# Agents never get the user's github.com credentials: on a bot permission error they stop and report.

action=$1
token_script="$(dirname "$0")/../hooks/agent-gh-token.mjs"

fallback() {
	if [ -n "$AGENT_CRED_FALLBACK" ]; then
		exec "$AGENT_CRED_FALLBACK" "$@"
	else
		exec git credential-manager "$@"
	fi
}

is_github_https() {
	printf '%s\n' "$1" | grep -qix 'protocol=https' &&
		printf '%s\n' "$1" | grep -qixE 'host=github\.com(:443)?'
}

if [ -n "$CLAUDECODE" ]; then
	agent=claude
elif [ -n "$ANTIGRAVITY_AGENT" ]; then
	agent=gemini
else
	fallback "$@"
fi

input=$(tr -d '\r')
if ! is_github_https "$input"; then
	printf '%s\n\n' "$input" | fallback "$@"
	exit $?
fi

case "$action" in
	get) node "$token_script" credential "$agent" || printf 'quit=1\n' ;;
	store|erase) exit 0 ;;
esac
