import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadProjectConfig } from "../config/check.ts";
import { Exit, fail } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";
import { type Env, type RunRequest, chooseProfile, permissionMode, providerEnv, strippedVariables, workerArgs, workerEnv, workerName } from "./worker.ts";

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

    ctx.io.err(`delegate: profile=${name} model=${profile.model ?? "default"} mode=${mode} session=${session.id}`);
    const child = Bun.spawn([claude, ...workerArgs(req, profile, mode, settings, session)], {
      cwd: workDir,
      env: workerEnv(ctx.env, provider, name, strippedVariables(profile), workerName(session.id)),
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    });
    // reason: BR-11, a signal to delegate goes to the worker; delegate waits for it so the
    // settings file holding the key is always removed.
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
