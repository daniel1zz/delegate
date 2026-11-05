#!/bin/sh
# Rule/decision reviewer for `canon work land` (config `review`): the prompt arrives on stdin,
# the verdict JSON must be printed on stdout. Uses the Claude Code CLI in print mode, on sonnet like canon's own reviewer.
set -eu
exec claude -p --model sonnet --output-format text
