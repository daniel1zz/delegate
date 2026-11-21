import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadProjectConfig } from "../config/check.ts";
import { Exit, fail } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";
import { checkReport, findTranscript, sizeOf } from "./report.ts";
import { type Env, type RunRequest, CANON_NAME, chooseProfile, permissionMode, providerEnv, strippedVariables, workerArgs, workerEnv, workerName } from "./worker.ts";

/** Refuses to run inside a worker (BR-7); checked before anything else is read. */
export function refuseNested(env: Env): void {
  if (env["CLAUDE_DELEGATE_CHILD"]) {
    fail(Exit.refused, "this session is itself a delegated worker; do the task yourself instead of delegating it");
  }
}

// reason: BR-11, every signal whose default action ends delegate is forwarded, or the settings
// file holding the key is left behind (SIGKILL cannot be caught).
const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;

/** `delegate run` (BR-8 to BR-11): start one worker and hand back its output and exit code. */
export async function run(root: string, req: RunRequest, ctx: { env: Env; cwd: string; io: Output }): Promise<number> {
  // reason: BR-9, the -n name is the worker's canon name too; one canon would refuse is a usage error here, before anything starts
  if (req.name !== undefined && !CANON_NAME.test(req.name)) fail(Exit.usage, `-n ${JSON.stringify(req.name)}: the worker's name is also its canon name, so it is letters, digits, - and _ only`);
  const { config } = loadProjectConfig(root);
  const { name, profile } = chooseProfile(config, req.profile);

  const workDir = req.cwd === undefined ? ctx.cwd : resolve(ctx.cwd, req.cwd);
  if (!existsSync(workDir) || !statSync(workDir).isDirectory()) fail(Exit.env, `--cwd directory does not exist: ${req.cwd}`);
  const claude = Bun.which("claude", { PATH: ctx.env["PATH"] ?? "" });
  if (claude === null) fail(Exit.env, "claude not found on PATH");

  const mode = permissionMode(config, profile);
  const session = req.resume === undefined ? { id: crypto.randomUUID(), resumed: false } : { id: req.resume, resumed: true };
  const provider = providerEnv(profile);

  // reason: BR-9, --settings outranks project settings, so a project's settings.json env cannot
  // point the worker elsewhere; the file holds the key, hence a private dir and mode 600.
  const dir = mkdtempSync(join(tmpdir(), "delegate-"));
  try {
    chmodSync(dir, 0o700);
    const settings = join(dir, "settings.json");
    writeFileSync(settings, JSON.stringify({ env: provider }), { mode: 0o600 });

    // reason: BR-21, a resumed session's transcript already holds older messages; only what this run appends counts.
    const offset = session.resumed ? sizeOf(findTranscript(ctx.env, workDir, session.id)) : 0;
    ctx.io.err(`delegate: profile=${name} model=${profile.model ?? "default"} mode=${mode} session=${session.id}`);
    const child = Bun.spawn([claude, ...workerArgs(req, profile, mode, settings, session)], {
      cwd: workDir,
      env: workerEnv(ctx.env, provider, name, strippedVariables(profile), workerName(session.id, req.name)),
      stdin: "ignore",
      // reason: BR-21, stdout is read in full so the report can be added to the JSON; the worker prints it once, at its end.
      stdout: "pipe",
      stderr: "inherit",
    });
    // reason: BR-11, a signal to delegate goes to the worker; delegate waits for it so the
    // settings file holding the key is always removed.
    const forward = (sig: NodeJS.Signals) => child.kill(sig);
    for (const s of FORWARDED) process.on(s, forward);
    try {
      const [code, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
      const sig = child.signalCode;
      emitStdout(stdout, ctx, workDir, session.id, offset);
      if (sig === null || sig === undefined) return code;
      return 128 + (typeof sig === "number" ? sig : constants.signals[sig]);
    } finally {
      for (const s of FORWARDED) process.off(s, forward);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Writes the worker's stdout, plus the report when BR-21 holds; a failed check never changes the run (BR-22). */
function emitStdout(stdout: string, ctx: { env: Env; io: Output }, workDir: string, id: string, offset: number): void {
  let text = stdout;
  try {
    const c = checkReport(stdout, ctx.env, workDir, id, offset);
    if (c.kind === "report") {
      text = c.stdout;
      ctx.io.err(c.notice);
    } else if (c.kind === "unchecked") {
      ctx.io.err(`delegate: cannot check whether the last message is the report: ${c.why}`);
    }
  } catch (e) {
    // reason: BR-22, an error while checking must not fail the run or lose the worker's output.
    ctx.io.err(`delegate: cannot check whether the last message is the report: ${e instanceof Error ? e.message : String(e)}`);
  }
  process.stdout.write(text);
}
