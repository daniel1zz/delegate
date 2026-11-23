import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadProjectConfig } from "../profiles/check.ts";
import { briefPath, DEFAULT_RESUME_BELOW, readBrief } from "../profiles/validate.ts";
import { Exit, fail } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";
import { hasLaneLessons, type LaneRequest, laneNote, measureContext, profilePrint } from "./lanes.ts";
import { checkReport, findTranscript, sizeOf } from "./report.ts";
import { engage, refuseBusySession, type RunHandle } from "./runs.ts";
import { checkReason } from "./why.ts";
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

type Child = Bun.Subprocess<"ignore", "pipe", "inherit">;

/** `delegate run` (BR-8 to BR-11, BR-23 to BR-26): start one worker and hand back its output and exit code. */
export async function run(root: string, req: RunRequest, ctx: { env: Env; cwd: string; io: Output }): Promise<number> {
  // reason: BR-9, the -n name is the worker's canon name too; one canon would refuse is a usage error here, before anything starts
  if (req.name !== undefined && !CANON_NAME.test(req.name)) fail(Exit.usage, `-n ${JSON.stringify(req.name)}: the worker's name is also its canon name, so it is letters, digits, - and _ only`);
  const { config } = loadProjectConfig(root);
  const lanes = config.lanes ?? {};
  // reason: BR-27, Object.hasOwn so names such as "constructor" are not found on the prototype.
  const lane = req.lane === undefined ? undefined : Object.hasOwn(lanes, req.lane) ? lanes[req.lane]! : undefined;
  if (req.lane !== undefined && lane === undefined) {
    fail(Exit.config, `lane "${req.lane}" not found; have: ${Object.keys(lanes).sort().join(", ") || "(no lanes in the config)"}`);
  }
  const { name, profile } = chooseProfile(config, req.profile ?? lane?.profile);

  // reason: BR-28, the chosen lane's brief is read once, after the profile and before BR-23, so a broken brief is exit 3 even without --why.
  let note: string | undefined;
  if (lane !== undefined) {
    const brief = readBrief(root, lane);
    if ("problem" in brief) fail(Exit.config, `lane "${req.lane}": brief: ${brief.problem}`);
    note = laneNote(req.lane!, lane.brief, brief.text);
  }

  // reason: BR-23 runs before BR-26 and before -C and finding claude, so a missing reason never queues (BR-24).
  const why = checkReason(name, profile, req.why);

  const workDir = req.cwd === undefined ? ctx.cwd : resolve(ctx.cwd, req.cwd);
  // reason: BR-26, the early check happens before -C and claude; engage repeats it under the lock.
  if (req.resume !== undefined) refuseBusySession(root, ctx.env, req.resume);

  if (!existsSync(workDir) || !statSync(workDir).isDirectory()) fail(Exit.env, `--cwd directory does not exist: ${req.cwd}`);
  const claude = Bun.which("claude", { PATH: ctx.env["PATH"] ?? "" });
  if (claude === null) fail(Exit.env, "claude not found on PATH");

  const mode = permissionMode(config, profile);
  const provider = providerEnv(profile);

  // reason: BR-9, --settings outranks project settings, so a project's settings.json env cannot
  // point the worker elsewhere; the file holds the key, hence a private dir and mode 600.
  const dir = mkdtempSync(join(tmpdir(), "delegate-"));
  let handle: RunHandle | undefined;
  let child: Child | undefined;

  // reason: BR-24, a signal before the worker starts leaves the queue and the slot, removes this
  // run's settings file and exits with 128 plus the signal; after the start it goes to the worker (BR-11).
  const onSignal = (sig: NodeJS.Signals) => {
    if (child !== undefined) {
      child.kill(sig);
      return;
    }
    handle?.drop();
    rmSync(dir, { recursive: true, force: true });
    process.exit(128 + constants.signals[sig]);
  };
  for (const s of FORWARDED) process.on(s, onSignal);
  try {
    chmodSync(dir, 0o700);
    const settings = join(dir, "settings.json");
    writeFileSync(settings, JSON.stringify({ env: provider }), { mode: 0o600 });

    let laneReq: LaneRequest | undefined;
    if (lane !== undefined) {
      let real = workDir;
      try {
        real = realpathSync(workDir);
      } catch {
        // reason: -C was checked above; a directory that vanished since keeps its given path.
      }
      laneReq = { lane: req.lane!, resumeBelow: lane.resume_below ?? DEFAULT_RESUME_BELOW, forceNew: req.forceNew === true, profile: name, print: profilePrint(profile), cwd: real, worktree: req.worktree ?? null };
    }
    handle = await engage({ root, env: ctx.env, profile: name, n: profile.max_concurrent, name: req.name, resume: req.resume, lane: laneReq, why, io: ctx.io });
    const session = handle.session;

    // reason: BR-21, a resumed session's transcript already holds older messages; only what this run appends counts.
    const offset = session.resumed ? sizeOf(findTranscript(ctx.env, workDir, session.id)) : 0;
    ctx.io.err(`delegate: profile=${name} model=${profile.model ?? "default"} mode=${mode} session=${session.id}`);
    if (why !== undefined) ctx.io.err(`delegate: why=${why}`);
    if (session.laneLine !== undefined) ctx.io.err(session.laneLine);
    let worker: Child;
    try {
      worker = Bun.spawn([claude, ...workerArgs(req, profile, mode, settings, session, note)], {
        cwd: workDir,
        env: workerEnv(ctx.env, provider, name, strippedVariables(profile), workerName(session.id, req.name)),
        stdin: "ignore",
        // reason: BR-21, stdout is read in full so the report can be added to the JSON; the worker prints it once, at its end.
        stdout: "pipe",
        stderr: "inherit",
      });
    } catch (e) {
      // reason: BR-24, a worker that cannot start releases the slot and the settings file and is an environment error.
      fail(Exit.env, `cannot start claude: ${e instanceof Error ? e.message : String(e)}`);
    }
    child = worker;
    try {
      handle.markSpawned(worker.pid);
    } catch (e) {
      // reason: BR-24, a started worker that cannot be recorded would escape the quota and BR-26;
      // stop it and wait for it before failing, so no worker runs without a record.
      worker.kill("SIGKILL");
      await worker.exited;
      throw e;
    }
    const [code, stdout] = await Promise.all([worker.exited, new Response(worker.stdout).text()]);
    const sig = worker.signalCode;
    const report = emitStdout(stdout, ctx, workDir, session.id, offset);
    const exit = sig === null || sig === undefined ? code : 128 + (typeof sig === "number" ? sig : constants.signals[sig]);
    if (lane !== undefined) {
      try {
        handle.finish(exit, measureContext(ctx.env, workDir, session.id, stdout));
      } catch (e) {
        // reason: BR-27, a failed write after the worker ran keeps the worker's exit code; the record stays without one.
        ctx.io.err(`delegate: cannot record the lane run: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (report !== undefined && hasLaneLessons(report)) {
        ctx.io.err(`delegate: lane=${req.lane} reported lessons: fold them into ${lane.brief}, or into a check if one can catch them`);
      }
    }
    return exit;
  } finally {
    for (const s of FORWARDED) process.off(s, onSignal);
    // reason: BR-24, the slot is released whenever the worker ends, whatever its exit code.
    handle?.drop();
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Writes the worker's stdout, plus the report when BR-21 holds; a failed check never changes the run (BR-22).
 * Returns the final report (BR-28): `.delegate_report` when added, else `.result`, if there is one.
 */
function emitStdout(stdout: string, ctx: { env: Env; io: Output }, workDir: string, id: string, offset: number): string | undefined {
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
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const r = typeof parsed["delegate_report"] === "string" ? parsed["delegate_report"] : parsed["result"];
    return typeof r === "string" ? r : undefined;
  } catch {
    return undefined;
  }
}
