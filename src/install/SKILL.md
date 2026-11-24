---
name: delegate
description: Run subagent work as headless `claude -p` worker sessions, each on the profile you pick by its description - a third-party Anthropic-compatible provider (another API, another model) or the owner's own subscription - while the main session stays on the subscription. Use whenever the project has .claude/delegate.local.json (the session-start hook says so and the Agent tool is then blocked), or when the user asks to set up, configure or debug delegation, worker profiles, or a third-party provider for subagents.
---

# delegate

Main session: subscription, normal login. Workers: `claude -p` processes started by
`~/.claude/skills/delegate/bin/delegate run`, each pointed at a profile from the
project's `.claude/delegate.local.json`. Workers are full Claude Code sessions (tools,
skills, project CLAUDE.md). A third-party profile is billed to its provider; a
`"subscription": true` profile runs on the owner's own subscription login.

Below, `delegate` means `~/.claude/skills/delegate/bin/delegate`.

## When it applies

- The config exists and `route_agent_tool` is not `false` → the hook blocks the Agent
  tool; every piece of work you would have given a subagent goes through `delegate run`.
- No config → nothing changes; use the Agent tool as usual.
- Inside a worker (`CLAUDE_DELEGATE_CHILD=1`) → do the work yourself; the Agent tool and
  `delegate run` both refuse.
- The hook only covers the Agent tool. A Workflow run still spawns its own agents.

## Setting up a project

1. Configure a provider once with `delegate provider set NAME --base-url URL --model MODEL`.
   It reads the API key from stdin without terminal echo (never as an argument), writes
   `~/.claude/delegate.template.json` with mode 600, preserves other profiles, and makes
   the first profile the default. Use `--description`, `--auth-header` or `--default` as needed.
   Subscription profiles and advanced fields can still be edited in that JSON file.
2. In the project: `delegate init`. It copies the template to
   `.claude/delegate.local.json` (mode 600) and keeps it out of git through
   `.git/info/exclude`, without touching tracked files, and registers the two hooks in
   the project's `.claude/settings.local.json` (also kept out of git). `--force`
   overwrites the config; without it an existing config is kept and only the hooks are
   (re)registered.
3. `delegate check` validates every profile and lists them (`*` marks the default);
   keys are never printed.

## Dispatching a worker

1. Pick the profile: the session-start note lists each profile with its description
   (also `delegate check`). Choose the one whose description fits the task and pass it as
   `-p <profile>`; without `-p` the default is used. If no description fits, use the
   default and say which profile you used.
2. Get your own session name: `ListAgents` prints "This session is <name>".
3. Pick where it works. In a canon project: create the worktree the canon way
   (`canon work start ...`) and pass `-C <worktree>`. Elsewhere: `-w <name>` makes
   claude create `.claude/worktrees/<name>`; a read-only task can run in place.
4. Run it with Bash `run_in_background: true` (you are notified when it ends; run
   several at once for parallel work):

   ```bash
   ~/.claude/skills/delegate/bin/delegate run -p <profile> -n <worker-name> -r <your-name> \
     -C <worktree> "<self-contained brief: goal, files, constraints, what to report>" \
     > <scratchpad>/<worker-name>.json
   ```

   Long briefs: write them to a file and pass `- < brief.md`.
   The `-n` name is also the worker's canon name (`CANON_SUBAGENT`): in a canon project,
   `canon work delegate <C-n> --to <worker-name>` before the run, and the worker claims it as
   that name. Use letters, digits, `-` and `_` only; anything else exits 2 before the worker starts.
5. The brief is the worker's only context, the same as for an Agent-tool subagent.

Options of `delegate run`: `-p/--profile`, `-n/--name`, `-C/--cwd`, `-w/--worktree`,
`-r/--report-to` (your session name; not claude's resume flag), `--resume <session id>`,
`--why <reason>`, `--lane <name>`, `--new`, `--project <dir>`. `delegate run --help` lists them.

A profile marked `needs --why` (config `requires_reason: true`) only starts when you pass
`--why "<reason>"` and the reason contains one of the parts of that profile's description
verbatim, cut at punctuation (for example `--why "hard design: C-27"` for the description
`hard design, tricky debugging`). The session-start note prints the description; copy the
part that fits the task. A missing or non-quoting reason exits 2 and nothing is started;
the reason is printed as `delegate: why=...` and listed by `delegate ps`.

A profile marked `at most N at once` (config `max_concurrent:`) starts at most N workers
in this project; a further `delegate run` prints `delegate: waiting: profile=...` and waits
for a slot, first come first served. It is normal for a queued run to sit there until a
worker ends; let it wait rather than starting a duplicate. `delegate ps` lists this
project's running and waiting runs (profile, `-n` name, session id, pids, since, reason).

## Lanes: one kind of task, its brief, and its session

A config may declare `lanes` (the session-start note lists them): each lane is one kind of
task (design, frame capture, gate tooling...) with a brief file and an optional profile.
Dispatch a task that belongs to a lane with `--lane <name>` (no `-p` needed when the lane
names a profile; `-p` still overrides it):

- delegate resumes the lane's earlier session when all of these hold: the same profile with
  the same source and model, the same `-C` directory and `-w`, the earlier run exited 0,
  nobody used that session since, it is not running, and its context was below the lane's
  `resume_below` (default 0.5; 0 never resumes). Otherwise it starts a new session. The
  line `delegate: lane=<name> resumed (...)` or `... new session: <reason>` says which and why.
- `--new` forces a new session; `--resume <id>` still names one explicitly.
- Every run of the lane, new or resumed, gets the lane's brief in its system prompt and is
  asked to end its report with a `Lane lessons` section for pitfalls the next worker should
  know. When the report has one, delegate prints
  `delegate: lane=<name> reported lessons: fold them into <brief>...`: put each lesson into
  the brief, or turn it into a check when one can catch it. delegate never edits the brief.
- One change, one worktree: since resuming needs the same `-C`, a lane's session carries
  over between rounds of the same change (review, fixes), not into another change; the
  brief is what carries lessons across changes.

## Talking to a running worker

- It shows up in `ListAgents` under its `-n` name; `SendMessage(to: "<worker-name>")`.
- With `-r <your-name>` it may `SendMessage` you when blocked; reply to its `from`.
- Messages are held, then expire, when the two sessions run in different permission
  modes. Workers default to `bypassPermissions`; if your session runs another mode, set
  `permission_mode` in the config to match it, or messaging will not work.
- After it exits: continue with `delegate run -p <same profile> --resume <session_id> "<follow-up>"`.

## Running a command as the owner

Inside a worker, every `claude` you start inherits the profile's provider environment: the
`sonnet`/`opus`/`haiku` aliases point at the third-party provider, not at the owner's models.
A command that must use the owner's own model and login — canon's rule-review command
(`claude -p --model sonnet ...`) is the usual case — must go through:

```bash
delegate as-owner -- claude -p --model sonnet ...
```

`as-owner` restores the environment the owner started `delegate` from (every variable the
worker changed, and removes the ones the owner did not have), drops the worker markers, then
runs the command with the same stdin, stdout, stderr and exit code. Outside a worker it runs
the command as is, so one line works both places. Use it in project configurations that run
such commands, for example canon's `review:` in `canon/config.yaml`:

```yaml
review: "delegate as-owner -- claude -p --model sonnet --output-format text"
```

If the worker's environment record cannot be parsed, `as-owner` exits 4 with an explanation
and does not run the command; there is no silent fallback to the provider environment.

## Reading the result

stdout is Claude Code's JSON result: `.result` (final reply), `.is_error`,
`.session_id`, `.total_cost_usd`. `.result` is only the worker's LAST message. When
that message is much shorter than the longest one the worker wrote in this run (a worker
that reported and then kept going), `delegate` adds `.delegate_report` (the longest
message in full) and `.delegate_report_reason`, and prints
`delegate: the last message looks shorter than the report; …` on stderr: read
`.delegate_report` instead of resuming the worker to ask for the report. If stderr says
`delegate: cannot check …`, the transcript could not be read and `.result` is all there is.
stderr starts with `delegate: profile=… model=… mode=… session=…`. Spot-check the claims that matter
(diff, test output) before relying on them; the worker's summary is not proof.

Exit codes: 0 ok · 1 refused (nested, config not gitignored or tracked) · 2 usage ·
3 config/profile missing or incomplete · 4 environment · 5 conflict (already exists, or
that session is already running or waiting in this project) ·
70 delegate bug · other = the worker's or the `as-owner` command's own exit code.

## Config: `<project>/.claude/delegate.local.json`

Holds API keys in plain text; `delegate` refuses to run unless git ignores it. Linked
worktrees do not have the file; `delegate` reads it from the main checkout.

```json
{
  "default": "cheap",
  "permission_mode": "bypassPermissions",
  "route_agent_tool": true,
  "profiles": {
    "cheap": {
      "description": "routine coding, tests, mechanical edits",
      "base_url": "https://api.example.com/anthropic",
      "api_key": "sk-...",
      "model": "provider-model-name"
    },
    "strong": {
      "base_url": "https://api.other.com/anthropic",
      "api_key": "sk-...",
      "auth_header": "x-api-key",
      "model": "big-model",
      "models": { "haiku": "small-model", "sonnet": "big-model", "opus": "big-model", "subagent": "big-model" },
      "timeout_ms": 600000,
      "permission_mode": "acceptEdits",
      "env": { "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1" },
      "extra_args": ["--max-turns", "40"]
    },
    "sub": {
      "subscription": true,
      "description": "hard design, tricky debugging, reviews that need the strongest model",
      "model": "opus",
      "requires_reason": true,
      "max_concurrent": 2
    }
  }
}
```

| Field | Required | Meaning |
|---|---|---|
| `default` | for runs without `-p` | profile used when none is named |
| `permission_mode` | no | worker permission mode for all profiles; default `bypassPermissions` |
| `route_agent_tool` | no | `false` (the boolean) keeps the Agent tool usable alongside `delegate` |
| `description` | no | one line: what tasks this profile is for; shown to the main agent so it can pick |
| `requires_reason` | no | `true`: `delegate run` must pass `--why` quoting a part of `description`; needs a description that splits into at least one segment |
| `max_concurrent` | no | positive integer: at most this many workers of this profile run at once in this project; further runs wait in a queue, first come first served |
| `subscription` | no | `true`: the worker uses the owner's own subscription login; no `base_url`/`api_key`/`auth_header` allowed |
| `base_url` | third-party: yes | provider's Anthropic-compatible endpoint → `ANTHROPIC_BASE_URL` |
| `api_key` | third-party: yes | sent as `Authorization: Bearer` (`ANTHROPIC_AUTH_TOKEN`) |
| `auth_header` | no | `"x-api-key"` sends it as `x-api-key` (`ANTHROPIC_API_KEY`) instead |
| `model` | third-party: yes; subscription: no | worker's main model (`--model`, `ANTHROPIC_MODEL`); on a subscription an alias such as `opus` works, and leaving it out uses the subscription's default |
| `models.opus/sonnet/haiku/subagent` | no | what the worker's internal aliases map to; third-party: each defaults to `model`; subscription: only the ones written are set |
| `effort` | no | one of `low`, `medium`, `high`, `xhigh`, `max` → `--effort <level>` (before `extra_args`; an `--effort` in `extra_args` wins); lower is faster and cheaper; shown next to the model in the profile list |
| `timeout_ms` | no | `API_TIMEOUT_MS` |
| `permission_mode` (profile) | no | overrides the top-level one |
| `env` | no | extra environment variables for the worker |
| `extra_args` | no | extra `claude` CLI arguments |

Lanes (top-level `lanes`, keyed by name: letters, digits, `-`, `_`):

| Field | Required | Meaning |
|---|---|---|
| `brief` | yes | path of the lane's brief, relative to the project root; at most 32768 bytes of UTF-8; `delegate check` checks every lane's file |
| `profile` | no | the lane's default profile (`-p` overrides it) |
| `description` | no | one line: which tasks belong to this lane |
| `resume_below` | no | 0 to 1, default 0.5: resume the earlier session only while its context share is below this; 0 never resumes |

## How it is wired

- `delegate run` validates the whole config, clears inherited credentials and provider
  switches (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`,
  `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_USE_BEDROCK/VERTEX/FOUNDRY`), sets the profile's
  env, and also passes it through a temporary `--settings` file (mode 600, removed when
  the worker ends) so a project's `settings.json` env cannot override the endpoint.
  A subscription profile keeps `CLAUDE_CODE_OAUTH_TOKEN` (the owner's login), clears the
  rest of that list, and sets only the model variables it names. `delegate run` also
  records the parent's original values of every variable it changed in
  `CLAUDE_DELEGATE_OWNER_ENV`, which `delegate as-owner` uses to undo exactly those changes.
- `delegate hook session-start` / `delegate hook pre-agent`, registered in
  each project's `.claude/settings.local.json` by `delegate init` (linked worktrees use the
  main checkout's copy): the first tells the session whether
  routing is on; the second denies the Agent tool where the config exists (and always
  inside a worker). A broken config keeps the Agent tool blocked rather than falling
  back silently.
