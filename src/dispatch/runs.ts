// BR-24, BR-25, BR-26: the records of this project's running and waiting `delegate run`s.
// They live under $HOME (never in the project, D-4), one directory per real project root, and
// a short-held lock makes the quota, the queue order and the session conflict atomic.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DelegateError, Exit, fail } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";
import type { Env } from "./worker.ts";

export interface RunRecord {
  /** Unique per run and separate from the session id, so repeated runs of one session never overwrite each other. */
  id: string;
  profile: string;
  name: string | null;
  session: string;
  /** The `delegate run` process (BR-25 `pid=`). */
  pid: number;
  /** Its start time as `ps` prints it, to tell a reused pid from the same process. */
  pidStart: string | null;
  workerPid: number | null;
  workerPidStart: string | null;
  /** `running` holds a slot (BR-24) or needs none; `waiting` is in the queue. */
  state: "waiting" | "running";
  /** Start of the run (worker started) or of the wait, UTC, seconds. */
  since: string;
  /** Arrival rank in this project; waiting runs take their turn by it (BR-24). */
  seq: number;
  why: string | null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const noise = () => Math.random().toString(36).slice(2);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** BR-25's `since`: UTC ISO 8601 to the second. */
export const utcSecond = (date: Date = new Date()): string => date.toISOString().replace(/\.\d{3}Z$/, "Z");

const startCache = new Map<number, string | null>();

/** The process's start time as `ps` prints it; null when ps cannot tell. Cached: it never changes. */
export function processStart(pid: number): string | null {
  const known = startCache.get(pid);
  if (known !== undefined) return known;
  let value: string | null = null;
  try {
    const r = Bun.spawnSync(["ps", "-p", String(pid), "-o", "lstart="], { stdout: "pipe", stderr: "pipe" });
    if (r.exitCode === 0) {
      const text = r.stdout.toString().trim();
      value = text === "" ? null : text;
    }
  } catch {
    value = null;
  }
  startCache.set(pid, value);
  return value;
}

/** Whether the process is still the same one: alive, and started when the record says (D-4 consequence). */
export function isAlive(pid: number, start: string | null): boolean {
  try {
    process.kill(pid, 0);
  } catch (e) {
    // reason: ESRCH means gone; EPERM means someone else's process, which is still alive.
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
  if (start === null) return true;
  const now = processStart(pid);
  return now === null || now === start;
}

/**
 * A record is ended when neither its `delegate run` nor its worker is alive (BR-24). While the
 * delegate is gone but the worker runs, the run still holds its slot and stays listed (BR-25).
 */
export function isActive(r: RunRecord): boolean {
  if (isAlive(r.pid, r.pidStart)) return true;
  return r.workerPid !== null && isAlive(r.workerPid, r.workerPidStart);
}

export function recordsRoot(env: Env): string {
  const home = env["HOME"];
  if (home === undefined || home === "") fail(Exit.env, "HOME is not set, so the run records cannot be read or written");
  return join(home, ".claude", "delegate", "runs");
}

/** BR-24: the project is its root by real path, so linked worktrees and their main checkout share records. */
export function projectRecordsDir(root: string, env: Env): string {
  let real = root;
  try {
    real = realpathSync(root);
  } catch {
    // reason: BR-3 already vetted --project; a root that vanished keeps its given path.
  }
  return join(recordsRoot(env), createHash("sha256").update(real).digest("hex"));
}

export function ensureRecordsDir(root: string, env: Env): string {
  const dir = projectRecordsDir(root, env);
  try {
    mkdirSync(dir, { recursive: true });
  } catch (e) {
    fail(Exit.env, `cannot create the run records directory ${dir}: ${message(e)}`);
  }
  return dir;
}

export function readRecords(dir: string): RunRecord[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    fail(Exit.env, `cannot read the run records directory ${dir}: ${message(e)}`);
  }
  const out: RunRecord[] = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
    const path = join(dir, name);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      if (e instanceof DelegateError) throw e;
      // reason: BR-24/BR-25, a run releases its record by unlinking it; one that vanished between
      // listing and reading has simply ended, which is not a records failure.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      fail(Exit.env, `cannot read the run record ${path}: ${message(e)}`);
    }
    const r = raw as Partial<RunRecord>;
    if (
      typeof r !== "object" || r === null ||
      typeof r.id !== "string" || typeof r.profile !== "string" || typeof r.session !== "string" ||
      typeof r.pid !== "number" || (r.state !== "waiting" && r.state !== "running") ||
      typeof r.since !== "string" || typeof r.seq !== "number"
    ) {
      fail(Exit.env, `cannot read the run record ${path}: unexpected content`);
    }
    out.push(r as RunRecord);
  }
  return out;
}

const recordPath = (dir: string, id: string) => join(dir, `${id}.json`);

/** Writes a record through a rename, so a concurrent `delegate ps` never reads half of it. */
function writeRecord(dir: string, r: RunRecord): void {
  const path = recordPath(dir, r.id);
  const temp = `${path}.${process.pid}.${noise()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(r));
    renameSync(temp, path);
  } catch (e) {
    rmSync(temp, { force: true });
    fail(Exit.env, `cannot write the run record ${path}: ${message(e)}`);
  }
}

/** The records still holding anything (BR-24's release rule), deleting the ones that ended. */
export function liveRecords(dir: string): RunRecord[] {
  const out: RunRecord[] = [];
  for (const r of readRecords(dir)) {
    if (isActive(r)) out.push(r);
    else {
      // reason: BR-24, an ended run is released before counting slots, so a crashed one never blocks the queue.
      rmSync(recordPath(dir, r.id), { force: true });
    }
  }
  return out;
}

interface Holder {
  pid: number;
  pidStart: string | null;
}

function readHolder(path: string): Holder | null {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<Holder>;
    return typeof raw.pid === "number" ? { pid: raw.pid, pidStart: typeof raw.pidStart === "string" ? raw.pidStart : null } : null;
  } catch {
    return null;
  }
}

const LOCK = ".lock";
const TAKEOVER = ".takeover";

/**
 * Runs fn while holding the project's records lock (mkdir is atomic). The critical sections are
 * tiny: clean the ended records, check the session, assign the rank, decide the slot, write.
 * A holder that is gone is taken over; a second lock directory serializes takeovers so two
 * processes never remove the lock at the same time.
 */
export async function withLock<T>(dir: string, fn: () => T | Promise<T>): Promise<T> {
  const lock = join(dir, LOCK);
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") {
        fail(Exit.env, `cannot lock the run records directory ${dir}: ${message(e)}`);
      }
    }
    const holder = readHolder(join(lock, "holder.json"));
    // reason: a lock directory without a holder is one still being created; only an old one is stale.
    const holderGone = holder === null ? !fresh(lock) : !isAlive(holder.pid, holder.pidStart);
    if (holderGone) takeOver(dir, lock);
    await sleep(5 + Math.floor(Math.random() * 20));
  }
  try {
    writeFileSync(join(lock, "holder.json"), JSON.stringify({ pid: process.pid, pidStart: processStart(process.pid) } satisfies Holder));
  } catch (e) {
    rmSync(lock, { recursive: true, force: true });
    fail(Exit.env, `cannot lock the run records directory ${dir}: ${message(e)}`);
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function fresh(path: string): boolean {
  try {
    return Date.now() - statSync(path).mtimeMs < 5000;
  } catch {
    return false;
  }
}

/** Removes a dead holder's lock, one takeover at a time. */
function takeOver(dir: string, lock: string): void {
  const token = join(dir, TAKEOVER);
  try {
    mkdirSync(token);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") return;
    // reason: the takeover token holder can die too; an old one is ignored rather than blocking every run.
    if (fresh(token)) return;
    rmSync(token, { recursive: true, force: true });
    return;
  }
  try {
    const holder = readHolder(join(lock, "holder.json"));
    const stillGone = holder === null || !isAlive(holder.pid, holder.pidStart);
    // reason: only the process holding the takeover token removes the lock, so two takeovers cannot interleave.
    if (stillGone) rmSync(lock, { recursive: true, force: true });
  } finally {
    rmSync(token, { recursive: true, force: true });
  }
}

export interface EngageOptions {
  root: string;
  env: Env;
  profile: string;
  /** The profile's max_concurrent as this run read it (BR-8); undefined means no limit and no queue. */
  n: number | undefined;
  name: string | undefined;
  session: string;
  why: string | undefined;
  io: Output;
}

export interface RunHandle {
  /** Records the worker pid as soon as spawn returns (BR-24, BR-25). */
  markSpawned(workerPid: number): void;
  /** Releases the slot and the record; safe from a signal handler. */
  drop(): void;
}

/**
 * BR-26 first, then BR-24: writes this run's record and, when the profile has max_concurrent,
 * waits until it can hold a slot. The session id is reserved in the same critical section, so
 * two resumed runs of one session cannot both pass.
 */
export async function engage(o: EngageOptions): Promise<RunHandle> {
  const dir = ensureRecordsDir(o.root, o.env);
  const id = `${process.pid}-${randomUUID()}`;
  const pidStart = processStart(process.pid);
  const record: RunRecord = {
    id,
    profile: o.profile,
    name: o.name ?? null,
    session: o.session,
    pid: process.pid,
    pidStart,
    workerPid: null,
    workerPidStart: null,
    state: "running",
    since: utcSecond(),
    seq: 0,
    why: o.why ?? null,
  };

  const first = await withLock(dir, () => {
    const records = liveRecords(dir);
    refuseTakenSession(records, o.session);
    record.seq = records.reduce((max, r) => Math.max(max, r.seq), 0) + 1;
    if (o.n === undefined) {
      record.state = "running";
      writeRecord(dir, record);
      return { waiting: false, holders: [] as string[] };
    }
    const same = records.filter((r) => r.profile === o.profile);
    const holders = same.filter((r) => r.state === "running");
    const can = canTake(record, holders.length, same, o.n);
    record.state = can ? "running" : "waiting";
    writeRecord(dir, record);
    return { waiting: !can, holders: holders.map((r) => r.name ?? r.session) };
  });

  if (first.waiting) {
    o.io.err(`delegate: waiting: profile=${o.profile} max_concurrent=${o.n} running=${first.holders.join(",")}`);
    for (;;) {
      await sleep(25 + Math.floor(Math.random() * 50));
      const acquired = await withLock(dir, () => {
        const records = liveRecords(dir);
        const mine = records.find((r) => r.id === record.id);
        if (mine === undefined) {
          // reason: BR-24, a record that disappeared must not mean a silent start; rewrite it and keep waiting.
          writeRecord(dir, record);
          return false;
        }
        const same = records.filter((r) => r.profile === o.profile);
        const can = canTake(mine, same.filter((r) => r.state === "running").length, same, o.n!);
        if (!can) return false;
        mine.state = "running";
        mine.since = utcSecond();
        writeRecord(dir, mine);
        record.state = "running";
        record.since = mine.since;
        return true;
      });
      if (acquired) break;
    }
  }

  return {
    markSpawned(workerPid: number): void {
      record.workerPid = workerPid;
      record.workerPidStart = processStart(workerPid);
      record.state = "running";
      record.since = utcSecond();
      writeRecord(dir, record);
    },
    drop(): void {
      rmSync(recordPath(dir, record.id), { force: true });
    },
  };
}

function refuseTakenSession(records: RunRecord[], session: string): void {
  const holder = records.find((r) => r.session === session);
  if (holder !== undefined) {
    fail(
      Exit.conflict,
      `session ${session} is already in use in this project by delegate run pid ${holder.pid} (${holder.state}); ` +
        `wait for it to end, or resume another session`,
    );
  }
}

/** BR-24: fewer than n holders, and nobody still waiting who arrived earlier. */
function canTake(mine: RunRecord, holders: number, same: RunRecord[], n: number): boolean {
  return holders < n && !same.some((r) => r.state === "waiting" && r.id !== mine.id && r.seq < mine.seq);
}

/** BR-26's early check, before -C and finding claude; engage repeats it under the lock. */
export function refuseBusySession(root: string, env: Env, session: string): void {
  refuseTakenSession(liveRecords(projectRecordsDir(root, env)), session);
}
