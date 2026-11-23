#!/bin/sh
# Rule/decision reviewer for `canon work land` (config `review`): the prompt arrives on stdin,
# the verdict JSON must be printed on stdout. Uses the Claude Code CLI in print mode, on sonnet like canon's own reviewer.
#
# reason: C-14 / BR-17, canon can run this from inside a delegate worker, where `claude` inherits
# the profile's provider environment and "sonnet" would mean the provider's model. as-owner
# restores the owner's environment first; outside a worker it runs the command as is.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
root=$(dirname -- "$here")
exec bun "$root/src/caller-contract/main.ts" as-owner -- claude -p --model sonnet --output-format text
