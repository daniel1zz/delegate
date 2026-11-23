// BR-27: lane records, session uses, and the choice between resuming a lane's earlier session
// and starting a new one. Everything here that decides runs inside the records lock (runs.ts).
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Profile, isSubscription } from "../profiles/validate.ts";
import { Exit, fail } from "../kernel/errors.ts";
import { findTranscript } from "./report.ts";
import type { Env } from "./worker.ts";

/** BR-27 condition 3: what makes a profile the same source and model. */
export interface ProfilePrint {
  subscription: boolean;
  base_url: string | null;
  model: string | null;
}

export const profilePrint = (p: Profile): ProfilePrint => ({
  subscription: isSubscription(p),
  base_url: isSubscription(p) ? null : p.base_url,
  model: p.model ?? null,
});

const samePrint = (a: ProfilePrint, b: ProfilePrint) => a.subscription === b.subscription && a.base_url === b.base_url && a.model === b.model;

/** A context measurement (BR-27): known tokens and window, or why it is unknown. */
export type Context = { tokens: number; window: number } | { unknown: string };

export interface LaneRecord {
  /** The run record's id, so a run updates only its own lane record. */
  id: string;
  lane: string;
  /** Rank in the project's use sequence; the lane's highest is its earlier run (BR-27). */
  seq: number;
  session: string;
  profile: string;
  print: ProfilePrint;
  /** Real path of the worker's working directory. */
  cwd: string;
  worktree: string | null;
  exit: number | null;
  context: Context | null;
}

/** One `delegate run`'s use of a session id (BR-27 condition 6). */
interface SessionUse {
  id: string;
  session: string;
  seq: number;
}

/** What one `delegate run --lane` asks for (BR-27). */
export interface LaneRequest {
  lane: string;
  resumeBelow: number;
  forceNew: boolean;
  profile: string;
  print: ProfilePrint;
  cwd: string;
  worktree: string | null;
}

/** The session this run uses and, for a lane, the stderr line that explains it (BR-27). */
export interface SessionChoice {
  id: string;
  resumed: boolean;
  laneLine?: string;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const noise = () => Math.random().toString(36).slice(2);

// reason: keeps the lane and use directories small; condition 6 only compares against kept lane records.
const KEEP_PER_LANE = 20;

const lanesDir = (dir: string) => join(dir, "lanes");
const usesDir = (dir: string) => join(dir, "uses");

function readAll<T>(sub: string): T[] {
  let names: string[];
  try {
    names = readdirSync(sub);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    fail(Exit.env, `cannot read the lane records directory ${sub}: ${message(e)}`);
  }
  const out: T[] = [];
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    const path = join(sub, name);
    try {
      out.push(JSON.parse(readFileSync(path, "utf8")) as T);
    } catch (e) {
      // reason: a record removed between listing and reading belongs to a run that never started (BR-27).
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      fail(Exit.env, `cannot read the lane record ${path}: ${message(e)}`);
    }
  }
  return out;
}

function writeJson(sub: string, id: string, value: unknown): void {
  const path = join(sub, `${id}.json`);
  const temp = `${path}.${process.pid}.${noise()}.tmp`;
  try {
    mkdirSync(sub, { recursive: true });
    writeFileSync(temp, JSON.stringify(value));
    renameSync(temp, path);
  } catch (e) {
    rmSync(temp, { force: true });
    fail(Exit.env, `cannot write the lane record ${path}: ${message(e)}`);
  }
}

const pct = (r: number) => String(r);

/** BR-27: the first condition that fails, or undefined when the earlier session can be resumed. */
function whyNew(req: LaneRequest, last: LaneRecord | undefined, uses: SessionUse[], busy: (s: string) => boolean): string | undefined {
  if (last === undefined) return "no earlier run";
  if (req.resumeBelow === 0) return "lane never resumes (resume_below 0)";
  if (last.profile !== req.profile) return `earlier run used profile ${last.profile}`;
  if (!samePrint(last.print, req.print)) return `profile ${req.profile} changed since the earlier run`;
  if (last.cwd !== req.cwd) return `earlier run worked in ${last.cwd}`;
  if (last.worktree !== req.worktree) return `earlier run used worktree ${last.worktree ?? "-"}`;
  if (last.exit === null) return "earlier run has no exit code";
  if (last.exit !== 0) return `earlier run exited ${last.exit}`;
  // reason: BR-27, a run still holding the session is reported as running before it counts as a later use.
  if (busy(last.session)) return `session ${last.session} is still running`;
  if (uses.some((u) => u.session === last.session && u.seq > last.seq)) return `session ${last.session} was resumed after the earlier run`;
  const c = last.context;
  if (c === null) return "context unknown: the earlier run recorded no measurement";
  if ("unknown" in c) return `context unknown: ${c.unknown}`;
  // reason: BR-27, compare the raw ratio, never a rounded one.
  if (c.tokens / c.window >= req.resumeBelow) return `context ${c.tokens}/${c.window} >= ${pct(req.resumeBelow)}`;
  return undefined;
}

export interface Reservation {
  session: SessionChoice;
  /** Records this run's session use (and lane record); call once the session passed BR-26. */
  commit(): void;
  /** BR-27: a run whose worker never started removes its records. */
  remove(): void;
  /** BR-27: after the worker exits, fill in this run's own lane record only. */
  finish(exit: number, context: Context): void;
}

/**
 * Inside the records lock: choose the session (BR-27) and prepare this run's records. `explicit` is
 * the --resume id; `busy` is BR-26's check against the live run records.
 */
export function reserve(dir: string, runId: string, explicit: string | undefined, lane: LaneRequest | undefined, busy: (s: string) => boolean): Reservation {
  const lanes = readAll<LaneRecord>(lanesDir(dir));
  const uses = readAll<SessionUse>(usesDir(dir));
  const seq = Math.max(0, ...uses.map((u) => u.seq), ...lanes.map((l) => l.seq)) + 1;

  let session: SessionChoice;
  if (explicit !== undefined) {
    session = { id: explicit, resumed: true, ...(lane ? { laneLine: `delegate: lane=${lane.lane} resumed by --resume` } : {}) };
  } else if (lane === undefined) {
    session = { id: crypto.randomUUID(), resumed: false };
  } else {
    const last = lanes.filter((l) => l.lane === lane.lane).sort((a, b) => b.seq - a.seq)[0];
    const reason = lane.forceNew ? "--new" : whyNew(lane, last, uses, busy);
    if (reason === undefined) {
      const c = last!.context as { tokens: number; window: number };
      session = { id: last!.session, resumed: true, laneLine: `delegate: lane=${lane.lane} resumed (context ${c.tokens}/${c.window} < ${pct(lane.resumeBelow)})` };
    } else {
      session = { id: crypto.randomUUID(), resumed: false, laneLine: `delegate: lane=${lane.lane} new session: ${reason}` };
    }
  }

  const record: LaneRecord | undefined =
    lane === undefined
      ? undefined
      : { id: runId, lane: lane.lane, seq, session: session.id, profile: lane.profile, print: lane.print, cwd: lane.cwd, worktree: lane.worktree, exit: null, context: null };

  return {
    session,
    commit() {
      writeJson(usesDir(dir), runId, { id: runId, session: session.id, seq } satisfies SessionUse);
      if (record !== undefined) {
        try {
          writeJson(lanesDir(dir), runId, record);
        } catch (e) {
          // reason: BR-27, a run that fails here never starts, so it leaves no session use behind either.
          rmSync(join(usesDir(dir), `${runId}.json`), { force: true });
          throw e;
        }
        prune(dir, [...lanes, record]);
      }
    },
    remove() {
      rmSync(join(usesDir(dir), `${runId}.json`), { force: true });
      rmSync(join(lanesDir(dir), `${runId}.json`), { force: true });
    },
    finish(exit, context) {
      if (record === undefined) return;
      writeJson(lanesDir(dir), runId, { ...record, exit, context });
    },
  };
}

/** Drops all but the newest lane records per lane, and the uses older than every kept lane record. */
function prune(dir: string, lanes: LaneRecord[]): void {
  const keep = new Set<string>();
  const byLane = new Map<string, LaneRecord[]>();
  for (const l of lanes) byLane.set(l.lane, [...(byLane.get(l.lane) ?? []), l]);
  for (const list of byLane.values()) for (const l of list.sort((a, b) => b.seq - a.seq).slice(0, KEEP_PER_LANE)) keep.add(l.id);
  for (const l of lanes) if (!keep.has(l.id)) rmSync(join(lanesDir(dir), `${l.id}.json`), { force: true });
  const kept = lanes.filter((l) => keep.has(l.id));
  if (kept.length === 0) return;
  const floor = Math.min(...kept.map((l) => l.seq));
  for (const u of readAll<SessionUse>(usesDir(dir))) if (u.seq < floor) rmSync(join(usesDir(dir), `${u.id}.json`), { force: true });
}

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/**
 * BR-27: the context a session ended with: the last assistant message's input tokens and its
 * model's window from the worker's JSON result. Any step that fails makes it unknown, never an error.
 */
export function measureContext(env: Env, workDir: string, session: string, stdout: string): Context {
  try {
    const path = findTranscript(env, workDir, session);
    if (path === null) return { unknown: `no transcript found for session ${session}` };
    let lines: string[];
    try {
      lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim() !== "");
    } catch (e) {
      return { unknown: `cannot read ${path}: ${message(e)}` };
    }
    let last: Record<string, unknown> | undefined;
    for (let i = 0; i < lines.length; i++) {
      let entry: unknown;
      try {
        entry = JSON.parse(lines[i]!);
      } catch {
        return { unknown: `line ${i + 1} of the transcript is not JSON` };
      }
      if (typeof entry === "object" && entry !== null && (entry as Record<string, unknown>)["type"] === "assistant") last = entry as Record<string, unknown>;
    }
    if (last === undefined) return { unknown: "the transcript has no assistant message" };
    const msg = last["message"] as Record<string, unknown> | undefined;
    const usage = msg?.["usage"] as Record<string, unknown> | undefined;
    const model = msg?.["model"];
    if (typeof usage !== "object" || usage === null || !isCount(usage["input_tokens"])) return { unknown: "the last assistant message has no usable usage" };
    const read = usage["cache_read_input_tokens"] ?? 0;
    const created = usage["cache_creation_input_tokens"] ?? 0;
    if (!isCount(read) || !isCount(created)) return { unknown: "the last assistant message has no usable usage" };
    if (typeof model !== "string") return { unknown: "the last assistant message names no model" };
    let result: unknown;
    try {
      result = JSON.parse(stdout);
    } catch {
      return { unknown: "the worker's stdout is not JSON" };
    }
    const window = ((result as Record<string, unknown> | null)?.["modelUsage"] as Record<string, Record<string, unknown>> | undefined)?.[model]?.["contextWindow"];
    if (!(typeof window === "number" && Number.isInteger(window) && window > 0)) return { unknown: `the worker's result has no positive contextWindow for ${model}` };
    return { tokens: (usage["input_tokens"] as number) + read + created, window };
  } catch (e) {
    return { unknown: message(e) };
  }
}

/** BR-28: a line that, trimmed and without leading #s and the spaces after them, is exactly "Lane lessons". */
export const hasLaneLessons = (report: string): boolean => report.split("\n").some((l) => l.trim().replace(/^#+\s*/, "") === "Lane lessons");

/** BR-28: the part of the worker's system prompt a lane adds. */
export function laneNote(lane: string, briefPath: string, brief: string): string {
  return (
    `\n\nYou are working in the lane "${lane}" of this project. Its brief (${briefPath}) follows; it holds what earlier workers in this lane learned.\n` +
    `----- lane brief -----\n${brief}\n----- end of lane brief -----\n` +
    `If you hit a pitfall the next worker in this lane should know about, end your final report with a section titled on its own line "Lane lessons", one pitfall per line.`
  );
}
