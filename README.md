# delegate

Route Claude Code subagent work to headless `claude -p` workers. Each worker uses either the third-party Anthropic-compatible provider configured for its profile or your own Claude subscription; the main session stays on its existing login.

## Requirements

- Bun 1.4.4 or later, available on `PATH`
- Claude Code, with the `claude` command available on `PATH`

## Install and configure

Install the command globally:

```sh
npm install -g @danielzz/delegate
```

Configure your first provider. Replace the URL and model with your provider's values; the command reads the API key without terminal echo and never accepts it as a command-line argument:

```sh
delegate provider set main --base-url https://provider.example/anthropic --model provider-model
```

Install the Claude Code skill and the standalone command copy:

```sh
delegate install
```

The copy lives at `~/.claude/skills/delegate/bin/delegate`. Removing the npm package or its cache afterward does not remove that copy.

You can configure and install without a global npm package as well:

```sh
npx @danielzz/delegate provider set main --base-url https://provider.example/anthropic --model provider-model
npx @danielzz/delegate install
```

After this npx flow, use `~/.claude/skills/delegate/bin/delegate` wherever the following examples use `delegate`.

## Enable delegate in a project

Run this in each project where you want delegation enabled:

```sh
delegate init
delegate check
```

`init` copies the configured user template into `.claude/delegate.local.json`, keeps it out of git, and registers hooks in that project's `.claude/settings.local.json`. To add another provider, change the profile name and pass `--default` if it should become the default:

```sh
delegate provider set strong --base-url https://other.example/anthropic --model big-model --default
```

Subscription profiles and advanced fields can still be edited in `~/.claude/delegate.template.json`; `provider set` preserves them.

To dispatch a task, use the installed Claude Code skill or run:

```sh
delegate run -p PROFILE "Your task"
```

Run `delegate --help` for the command list and `delegate run --help` for worker options.
