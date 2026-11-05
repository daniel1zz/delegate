// `delegate as-owner`: run a command with the environment the owner started delegate from.
import { constants } from "node:os";
import { Exit, fail } from "../kernel/errors.ts";
import { type Env, OWNER_ENV } from "./worker.ts";

/** The owner's environment as the worker recorded it; unchanged when there is no record (BR-17). */
export function ownerEnvironment(parent: Env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parent)) if (v !== undefined) env[k] = v;
  const raw = parent[OWNER_ENV];
  if (raw === undefined) return env;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    // reason: BR-17, a broken record must not fall back to the worker's provider environment.
    fail(Exit.env, `${OWNER_ENV} is not valid JSON: ${(e as Error).message}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    fail(Exit.env, `${OWNER_ENV} must be a JSON object of variable names to string values or null`);
  }
  for (const [k, v] of Object.entries(parsed)) {
    if (v === null) delete env[k];
    else if (typeof v === "string") env[k] = v;
    else fail(Exit.env, `${OWNER_ENV} has an invalid value for ${k}: expected a string or null`);
  }
  delete env["CLAUDE_DELEGATE_CHILD"];
  delete env["CLAUDE_DELEGATE_PROFILE"];
  delete env[OWNER_ENV];
  return env;
}

// reason: BR-18 and BR-11 alike, a signal to delegate goes to the command it is standing in for,
// and delegate waits so it can report the command's own exit status.
const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;

/** `delegate as-owner -- <command> [args...]` (BR-17, BR-18). */
export async function asOwner(argv: readonly string[], ctx: { env: Env; cwd: string }): Promise<number> {
  const env = ownerEnvironment(ctx.env);
  const [command, ...args] = argv as [string, ...string[]];
  let child: ReturnType<typeof Bun.spawn>;
  try {
    child = Bun.spawn([command, ...args], { cwd: ctx.cwd, env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  } catch (e) {
    fail(Exit.env, `as-owner: cannot run ${command}: ${(e as Error).message}`);
  }
  const forward = (sig: NodeJS.Signals) => child.kill(sig);
  for (const s of FORWARDED) process.on(s, forward);
  try {
    const code = await child.exited;
    const sig = child.signalCode;
    if (sig === null || sig === undefined) return code;
    return 128 + (typeof sig === "number" ? sig : constants.signals[sig]);
  } finally {
    for (const s of FORWARDED) process.off(s, forward);
  }
}
