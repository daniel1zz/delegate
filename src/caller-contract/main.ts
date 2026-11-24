#!/usr/bin/env bun
import { check } from "../profiles/check.ts";
import { init } from "../profiles/init.ts";
import { projectRoot } from "../profiles/locate.ts";
import { providerSet } from "../profiles/provider.ts";
import { asOwner } from "../dispatch/as-owner.ts";
import { ps } from "../dispatch/ps.ts";
import { refuseNested, run } from "../dispatch/run.ts";
import { install } from "../install/install.ts";
import { HOOK_EVENTS, type HookEvent, hook } from "../routing/hook.ts";
import { DelegateError, Exit, fail } from "../kernel/errors.ts";
import { type Output, processOutput, readSecret } from "../kernel/io.ts";
import { type CommandSpec, parseArgs } from "./args.ts";

const project = { names: ["--project"], key: "project", takesValue: true } as const;
const valued = (key: string, ...names: string[]) => ({ names, key, takesValue: true });

interface Command {
  summary: string;
  usage: string;
  spec: CommandSpec;
  run(parsed: ReturnType<typeof parseArgs>, ctx: Context): number | Promise<number>;
}

interface Context {
  env: Record<string, string | undefined>;
  cwd: string;
  io: Output;
  readStdin(): Promise<string>;
  readSecret(): Promise<string>;
}

const commands: Record<string, Command> = {
  provider: {
    summary: "add or update a third-party provider in ~/.claude/delegate.template.json (the key is read without echo)",
    usage: [
      "delegate provider set NAME --base-url URL --model MODEL [--auth-header bearer|x-api-key] [--description TEXT] [--default]",
      "",
      "Reads the API key from stdin without terminal echo; there is deliberately no --api-key option.",
      "The first profile becomes the default. Other profiles and settings are preserved.",
    ].join("\n"),
    spec: {
      options: [
        valued("baseUrl", "--base-url"),
        valued("model", "--model"),
        valued("authHeader", "--auth-header"),
        valued("description", "--description"),
        { names: ["--default"], key: "default", takesValue: false },
      ],
      positionals: 2,
      positionalHint: "set NAME",
    },
    run: async (p, ctx) => {
      const [action, name] = p.positionals;
      if (action !== "set") fail(Exit.usage, `provider: unknown command ${action} (expected set)`);
      const home = ctx.env["HOME"];
      if (!home) fail(Exit.env, "HOME is not set");
      return providerSet(home, name!, {
        baseUrl: p.values["baseUrl"],
        model: p.values["model"],
        authHeader: p.values["authHeader"],
        description: p.values["description"],
        makeDefault: p.flags.has("default"),
      }, ctx.readSecret, ctx.io);
    },
  },
  init: {
    summary: "turn delegate on here: copy ~/.claude/delegate.template.json into this project, register its hooks, keep both out of git",
    usage: "delegate init [--force] [--project DIR]",
    spec: { options: [project, { names: ["--force"], key: "force", takesValue: false }], positionals: 0 },
    run: (p, ctx) => {
      const home = ctx.env["HOME"];
      if (!home) fail(Exit.env, "HOME is not set");
      return init(projectRoot(p.values["project"], ctx.env, ctx.cwd), home, p.flags.has("force"), ctx.io);
    },
  },
  check: {
    summary: "validate this project's config and list its profiles (keys are never printed)",
    usage: "delegate check [--project DIR]",
    spec: { options: [project], positionals: 0 },
    run: (p, ctx) => check(projectRoot(p.values["project"], ctx.env, ctx.cwd), ctx.io),
  },
  ps: {
    summary: "list this project's running and waiting workers with their profile, session and reason",
    usage: "delegate ps [--project DIR]",
    // reason: BR-25, ps reads no config, so it skips the git guard and validation that check and run do.
    spec: { options: [project], positionals: 0 },
    run: (p, ctx) => ps(projectRoot(p.values["project"], ctx.env, ctx.cwd), ctx.env, ctx.io),
  },
  run: {
    summary: "run one task in a claude -p worker on the project's configured provider",
    usage: [
      "delegate run [options] <prompt | ->",
      "",
      "  -p, --profile NAME     profile from the config (default: the config's \"default\")",
      "  -n, --name NAME        display name of the worker session",
      "  -C, --cwd DIR          run the worker in DIR (for example a worktree you created)",
      "  -w, --worktree NAME    let claude create a git worktree named NAME for the worker",
      "  -r, --report-to NAME   your own session name; the worker may SendMessage it when blocked",
      "      --resume ID        continue an earlier worker session",
      "      --why TEXT         why this profile fits the task; required by a profile with requires_reason,",
      "                         and it must quote a segment of that profile's description",
      "      --lane NAME        the config's lane this task belongs to: resume its earlier session when",
      "                         possible, and add its brief to the worker's system prompt",
      "      --new              with --lane: start a new session even when the earlier one could be resumed",
      "      --project DIR      project root holding .claude/delegate.local.json",
      "",
      "A prompt of \"-\" is read from stdin. The worker's JSON result goes to stdout; the",
      "session id is printed to stderr before the worker starts.",
    ].join("\n"),
    spec: {
      options: [
        project,
        valued("profile", "-p", "--profile"),
        valued("name", "-n", "--name"),
        valued("cwd", "-C", "--cwd"),
        valued("worktree", "-w", "--worktree"),
        valued("reportTo", "-r", "--report-to"),
        valued("resume", "--resume"),
        valued("why", "--why"),
        valued("lane", "--lane"),
        { names: ["--new"], key: "new", takesValue: false },
      ],
      positionals: 1,
      positionalHint: "quote the prompt",
    },
    run: async (p, ctx) => {
      refuseNested(ctx.env);
      // reason: BR-2, BR-27: --new only chooses within a lane, and --resume already names the session.
      if (p.flags.has("new") && p.values["lane"] === undefined) fail(Exit.usage, "run: --new needs --lane");
      if (p.flags.has("new") && p.values["resume"] !== undefined) fail(Exit.usage, "run: --new and --resume cannot be used together");
      const arg = p.positionals[0]!;
      const prompt = arg === "-" ? await ctx.readStdin() : arg;
      if (prompt.trim() === "") fail(Exit.usage, `run: the prompt is empty${arg === "-" ? " (nothing on stdin)" : ""}`);
      const v = p.values;
      return run(
        projectRoot(v["project"], ctx.env, ctx.cwd),
        { prompt, profile: v["profile"], name: v["name"], cwd: v["cwd"], worktree: v["worktree"], reportTo: v["reportTo"], resume: v["resume"], why: v["why"], lane: v["lane"], forceNew: p.flags.has("new") },
        ctx,
      );
    },
  },
  "as-owner": {
    summary: "run a command in the owner's original environment instead of the worker's",
    usage: [
      "delegate as-owner -- <command> [args...]",
      "",
      "Inside a worker, restores the environment the owner started delegate from, so a command",
      "that must use the owner's own model and login (for example canon's review command) runs",
      "as it would outside. Outside a worker it runs the command as is.",
    ].join("\n"),
    // reason: BR-18, everything after -- is the command line, unchanged, so options are not parsed.
    spec: { options: [], positionals: "*", restAfterTerminator: true },
    run: (p, ctx) => asOwner(p.positionals, ctx),
  },
  install: {
    summary: "install this program and the delegate skill into ~/.claude (hooks are registered per project by init)",
    usage: "delegate install",
    spec: { options: [], positionals: 0 },
    run: (_p, ctx) => {
      const home = ctx.env["HOME"];
      if (!home) fail(Exit.env, "HOME is not set");
      return install(home, ctx.io);
    },
  },
  hook: {
    summary: "Claude Code hook: session-start reminder, pre-agent blocks the Agent tool where delegate is on",
    usage: "delegate hook <session-start | pre-agent>   (reads the hook's JSON on stdin)",
    spec: { options: [], positionals: 1, positionalHint: "session-start or pre-agent" },
    run: async (p, ctx) => {
      const event = p.positionals[0]!;
      if (!(HOOK_EVENTS as readonly string[]).includes(event)) {
        fail(Exit.usage, `hook: unknown event ${event} (expected ${HOOK_EVENTS.join(" or ")})`);
      }
      // reason: BR-12 rule 0 reads the subagent type; reading also drains stdin so Claude Code never blocks writing it.
      const input = await ctx.readStdin();
      return hook(event as HookEvent, ctx.env, ctx.cwd, ctx.io, input);
    },
  },
};

function usage(): string {
  const width = Math.max(...Object.keys(commands).map((c) => c.length));
  return [
    "usage: delegate <command> [options]",
    "",
    "commands:",
    ...Object.entries(commands).map(([name, c]) => `  ${name.padEnd(width)}  ${c.summary}`),
    "",
    "delegate <command> --help shows a command's options.",
  ].join("\n");
}

export async function main(argv: readonly string[], ctx: Context): Promise<number> {
  try {
    const [name, ...rest] = argv;
    if (name === undefined) fail(Exit.usage, `missing command\n${usage()}`);
    if (name === "-h" || name === "--help") {
      ctx.io.out(usage());
      return Exit.ok;
    }
    // reason: BR-2, a plain index would find Object.prototype members such as "toString".
    const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
    if (command === undefined) {
      fail(Exit.usage, name.startsWith("-") ? `unknown option ${name}` : `unknown command ${name}`);
    }
    const parsed = parseArgs(name, command.spec, rest);
    if (parsed.help) {
      ctx.io.out(`usage: ${command.usage}\n\n${command.summary}`);
      return Exit.ok;
    }
    return await command.run(parsed, ctx);
  } catch (e) {
    if (e instanceof DelegateError) {
      for (const line of e.message.split("\n")) ctx.io.err(`delegate: ${line}`);
      return e.code;
    }
    ctx.io.err(`delegate: internal error: ${(e as Error).stack ?? String(e)}`);
    return Exit.bug;
  }
}

if (import.meta.main) {
  const ctx: Context = { env: process.env, cwd: process.cwd(), io: processOutput, readStdin: () => Bun.stdin.text(), readSecret };
  process.exit(await main(process.argv.slice(2), ctx));
}
