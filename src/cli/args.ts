import { Exit, fail } from "../kernel/errors.ts";

/** One option of a subcommand: the names it answers to and whether it takes a value. */
export interface OptionSpec {
  names: readonly string[];
  key: string;
  takesValue: boolean;
}

export interface CommandSpec {
  options: readonly OptionSpec[];
  /** How many positional arguments the subcommand takes: exactly this many. */
  positionals: number;
  /** Added to the "wrong number of arguments" error, e.g. "quote the prompt". */
  positionalHint?: string;
}

export interface Parsed {
  values: Record<string, string>;
  flags: Set<string>;
  positionals: string[];
  help: boolean;
}

/** Parses one subcommand's arguments; anything it does not declare is a usage error (BR-2). */
export function parseArgs(command: string, spec: CommandSpec, argv: readonly string[]): Parsed {
  const parsed: Parsed = { values: {}, flags: new Set(), positionals: [], help: false };
  let onlyPositionals = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!onlyPositionals && arg === "--") {
      onlyPositionals = true;
      continue;
    }
    if (!onlyPositionals && (arg === "-h" || arg === "--help")) {
      parsed.help = true;
      continue;
    }
    // reason: a lone "-" is the stdin prompt, a positional, not an option.
    if (!onlyPositionals && arg.startsWith("-") && arg !== "-") {
      const opt = spec.options.find((o) => o.names.includes(arg));
      if (opt === undefined) fail(Exit.usage, `${command}: unknown option ${arg}`);
      if (opt.takesValue) {
        const value = argv[i + 1];
        if (value === undefined) fail(Exit.usage, `${command}: ${arg} needs a value`);
        parsed.values[opt.key] = value;
        i++;
      } else {
        parsed.flags.add(opt.key);
      }
      continue;
    }
    parsed.positionals.push(arg);
  }
  if (!parsed.help && parsed.positionals.length !== spec.positionals) {
    fail(
      Exit.usage,
      spec.positionals === 0
        ? `${command}: unexpected argument ${parsed.positionals[0]}`
        : `${command}: expected ${spec.positionals} argument(s), got ${parsed.positionals.length}${spec.positionalHint ? ` (${spec.positionalHint})` : ""}`,
    );
  }
  return parsed;
}
