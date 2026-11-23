// BR-25: `delegate ps` lists this project's running and waiting runs. It reads no config.
import { Exit } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";
import { isActive, projectRecordsDir, type RunRecord, readRecords } from "./runs.ts";
import type { Env } from "./worker.ts";

/** BR-25: control characters would break the tab-separated fields, so they are written as \u00XX. */
const escapeField = (s: string): string => s.replace(/[\u0000-\u001f\u007f]/g, (c) => `\\u00${c.charCodeAt(0).toString(16).padStart(2, "0")}`);

function line(r: RunRecord): string {
  const base = `${r.state}\t${escapeField(r.profile)}\t${r.name === null ? "-" : escapeField(r.name)}\tsession=${escapeField(r.session)}\tpid=${r.pid}\tworker=${r.workerPid ?? "-"}\tsince=${r.since}`;
  // reason: BR-25, lane= comes after since and before why.
  const withLane = r.lane === undefined || r.lane === null ? base : `${base}\tlane=${r.lane}`;
  return r.why === null ? withLane : `${withLane}\twhy=${r.why}`;
}

export function ps(root: string, env: Env, io: Output): number {
  const active = readRecords(projectRecordsDir(root, env)).filter(isActive);
  // reason: BR-25, running first by start time, then waiting by arrival rank (since is only to the second).
  const running = active.filter((r) => r.state === "running").sort((a, b) => a.since.localeCompare(b.since) || a.seq - b.seq);
  const waiting = active.filter((r) => r.state === "waiting").sort((a, b) => a.seq - b.seq);
  for (const r of [...running, ...waiting]) io.out(line(r));
  return Exit.ok;
}
