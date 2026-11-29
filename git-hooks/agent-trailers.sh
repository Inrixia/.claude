#!/bin/sh
# Global git config prepare-commit-msg hook: adds the active agent's bot Co-authored-by trailer.
# Config hooks run before the repo's own hook (husky etc.), so no chaining is needed.

msg_file=$1
commit_source=$2

if [ "$commit_source" = merge ]; then
	exit 0
fi

git_dir=$(git rev-parse --absolute-git-dir) || exit 0
if [ -d "$git_dir/rebase-merge" ] ||
	[ -d "$git_dir/rebase-apply" ] ||
	[ -e "$git_dir/MERGE_HEAD" ] ||
	[ -e "$git_dir/CHERRY_PICK_HEAD" ]; then
	exit 0
fi

if [ -n "$CLAUDECODE" ]; then
	trailer="Co-authored-by: inrixia-claude[bot] <362196009+inrixia-claude[bot]@users.noreply.github.com>"
elif [ -n "$ANTIGRAVITY_AGENT" ]; then
	trailer="Co-authored-by: inrixia-gemini[bot] <362196702+inrixia-gemini[bot]@users.noreply.github.com>"
else
	exit 0
fi

git interpret-trailers --in-place --no-divider --if-exists addIfDifferent --trailer "$trailer" "$msg_file"
