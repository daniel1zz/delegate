// BR-24, BR-25, BR-26: the records of this project's running and waiting `delegate run`s.
// They live under $HOME (never in the project, D-4), one directory per real project root, and
// a short-held kernel file lock makes the quota, the queue order and the session conflict atomic.
import { createHash, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dlopen, FFIType, read } from "bun:ffi";
import { DelegateError, Exit, fail } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";
import { type Context, type LaneRequest, reserve, type SessionChoice } from "./lanes.ts";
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
  /** BR-25: the --lane of this run, if any (older records have no field). */
  lane?: string | null;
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

const LOCK = ".lock";
const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_UN = 8;
// reason: flock reports a held lock as EWOULDBLOCK, 35 on macOS and EAGAIN 11 on Linux;
// a signal interrupting the call (EINTR 4) is retried too, the kernel never left the lock held.
const RETRY = new Set([4, 11, 35]);

interface FlockLib {
  flock(fd: number, operation: number): number;
  errno(): number;
}

let flockLib: FlockLib | null | undefined;

/** The C flock(2) of the platform's libc, loaded once; null when no library provides it. */
function loadFlock(): FlockLib | null {
  if (flockLib !== undefined) return flockLib;
  const candidates: [string, string][] =
    process.platform === "darwin"
      ? [["libSystem.B.dylib", "__error"]]
      : [
          ["libc.so.6", "__errno_location"],
          ["libc.so", "__errno_location"],
          ["libc.musl-x86_64.so.1", "__errno_location"],
          ["libc.musl-aarch64.so.1", "__errno_location"],
        ];
  for (const [library, errnoSymbol] of candidates) {
    try {
      const symbols = dlopen(library, {
        flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
        [errnoSymbol]: { args: [], returns: FFIType.ptr },
      }).symbols as Record<string, (...args: number[]) => number>;
      flockLib = {
        flock: (fd, operation) => symbols["flock"]!(fd, operation),
        errno: () => read.i32(symbols[errnoSymbol]!()),
      };
      return flockLib;
    } catch {
      // reason: try the next libc name; the caller fails loudly when none works (no silent unlocked fallback).
    }
  }
  flockLib = null;
  return null;
}

/**
 * Runs fn while holding the project's records lock, a flock(2) on a plain file. The kernel
 * releases it when the process ends, even on SIGKILL, so a crashed run can never leave the
 * lock held and no takeover can race another. The critical sections are tiny: clean the ended
 * records, check the session, assign the rank, decide the slot, write.
 */
export async function withLock<T>(dir: string, fn: () => T | Promise<T>): Promise<T> {
  const lib = loadFlock();
  if (lib === null) fail(Exit.env, `cannot lock the run records directory ${dir}: this system's libc provides no flock`);
  const path = join(dir, LOCK);
  let fd: number;
  try {
    fd = openSync(path, "a");
  } catch (e) {
    fail(Exit.env, `cannot open the run records lock ${path}: ${message(e)}`);
  }
  try {
    for (;;) {
      if (lib.flock(fd, LOCK_EX | LOCK_NB) === 0) break;
      const errno = lib.errno();
      if (!RETRY.has(errno)) fail(Exit.env, `cannot lock the run records directory ${dir}: flock failed (errno ${errno})`);
      await sleep(5 + Math.floor(Math.random() * 20));
    }
    try {
      return await fn();
    } finally {
      lib.flock(fd, LOCK_UN);
    }
  } finally {
    // reason: closing the descriptor releases the kernel lock too, even if LOCK_UN above did not run.
    closeSync(fd);
  }
}

export interface EngageOptions {
  root: string;
  env: Env;
  profile: string;
  /** The profile's max_concurrent as this run read it (BR-8); undefined means no limit and no queue. */
  n: number | undefined;
  name: string | undefined;
  /** --resume's id; without it the session is new, or chosen by the lane (BR-27). */
  resume: string | undefined;
  lane: LaneRequest | undefined;
  why: string | undefined;
  io: Output;
}

export interface RunHandle {
  /** The session this run uses, chosen once under the lock before any queueing (BR-27). */
  session: SessionChoice;
  /** BR-27: after the worker exits, fill in this run's lane record. */
  finish(exit: number, context: Context): void;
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
    session: "",
    pid: process.pid,
    pidStart,
    workerPid: null,
    workerPidStart: null,
    state: "running",
    since: utcSecond(),
    seq: 0,
    why: o.why ?? null,
    lane: o.lane?.lane ?? null,
  };
  let reservation: ReturnType<typeof reserve> | undefined;

  const first = await withLock(dir, () => {
    const records = liveRecords(dir);
    // reason: BR-27, the lane's choice is made in the same critical section as BR-26, so two
    // runs of one lane never both resume one session; the loser starts a new one instead of exit 5.
    reservation = reserve(dir, id, o.resume, o.lane, (s) => records.some((r) => r.session === s));
    record.session = reservation.session.id;
    refuseTakenSession(records, record.session);
    reservation.commit();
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

  let spawned = false;
  const reserved = reservation!;
  return {
    session: reserved.session,
    finish(exit: number, context: Context): void {
      reserved.finish(exit, context);
    },
    markSpawned(workerPid: number): void {
      spawned = true;
      // reason: a test seam; a real write failure here is otherwise unreachable on purpose, and
      // run() must stop the worker it already started before failing (BR-24).
      if (o.env["DELEGATE_TEST_FAIL_RECORD_WRITE_AFTER_SPAWN"]) {
        fail(Exit.env, `cannot write the run record ${recordPath(dir, record.id)}: injected failure (DELEGATE_TEST_FAIL_RECORD_WRITE_AFTER_SPAWN)`);
      }
      record.workerPid = workerPid;
      record.workerPidStart = processStart(workerPid);
      record.state = "running";
      record.since = utcSecond();
      writeRecord(dir, record);
    },
    drop(): void {
      rmSync(recordPath(dir, record.id), { force: true });
      // reason: BR-27, a run whose worker never started leaves no lane record or session use behind.
      if (!spawned) reserved.remove();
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
