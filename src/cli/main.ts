#!/usr/bin/env bun
import { check } from "../config/check.ts";
import { init } from "../config/init.ts";
import { projectRoot } from "../config/locate.ts";
import { DelegateError, Exit, fail } from "../kernel/errors.ts";
import { type Output, processOutput } from "../kernel/io.ts";
import { type CommandSpec, parseArgs } from "./args.ts";

const project = { names: ["--project"], key: "project", takesValue: true } as const;

interface Command {
  summary: string;
  usage: string;
  spec: CommandSpec;
  run(parsed: ReturnType<typeof parseArgs>, ctx: Context): number;
}

interface Context {
  env: Record<string, string | undefined>;
  cwd: string;
  io: Output;
}

const commands: Record<string, Command> = {
  init: {
    summary: "copy ~/.claude/delegate.template.json into this project and keep it out of git",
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

export function main(argv: readonly string[], ctx: Context): number {
  try {
    const [name, ...rest] = argv;
    if (name === undefined) fail(Exit.usage, `missing command\n${usage()}`);
    if (name === "-h" || name === "--help") {
      ctx.io.out(usage());
      return Exit.ok;
    }
    const command = commands[name];
    if (command === undefined) {
      fail(Exit.usage, name.startsWith("-") ? `unknown option ${name}` : `unknown command ${name}`);
    }
    const parsed = parseArgs(name, command.spec, rest);
    if (parsed.help) {
      ctx.io.out(`usage: ${command.usage}\n\n${command.summary}`);
      return Exit.ok;
    }
    return command.run(parsed, ctx);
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
  process.exit(main(process.argv.slice(2), { env: process.env, cwd: process.cwd(), io: processOutput }));
}
