// BR-21, BR-22: when the worker's last message is not its report, hand back the longest message of this run.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Env } from "./worker.ts";

// BR-21: the thresholds; a report is at least this long, a "last message" is shorter than this, and the report is at least 3 times longer.
export const MIN_REPORT = 500;
export const MAX_RESULT = 1000;
export const RATIO = 3;

export const REPORT_NOTICE = "delegate: the last message looks shorter than the report; the longest message of this run is in .delegate_report";

const projectsDir = (env: Env): string => join(env["CLAUDE_CONFIG_DIR"] ?? join(env["HOME"] ?? homedir(), ".claude"), "projects");

/** Claude Code's project directory name for a working directory (BR-22): every non-alphanumeric character becomes "-". */
export const projectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, "-");

/** The transcript file of a session (BR-22), or null when there is none. */
export function findTranscript(env: Env, workDir: string, sessionId: string): string | null {
  const root = projectsDir(env);
  const file = `${sessionId}.jsonl`;
  let real = workDir;
  try {
    real = realpathSync(workDir);
  } catch {
    // keep the given path; the scan below still finds the file
  }
  const direct = join(root, projectSlug(real), file);
  if (existsSync(direct)) return direct;
  // reason: BR-22, -w worktrees and very long paths change the directory name, the session id is unique anyway.
  if (!existsSync(root)) return null;
  for (const d of readdirSync(root)) {
    const p = join(root, d, file);
    if (existsSync(p)) return p;
  }
  return null;
}

/** Every assistant text block in the transcript text, in order (BR-21). */
export function assistantTexts(jsonl: string): string[] {
  const out: string[] = [];
  for (const line of jsonl.split("\n")) {
    if (line.trim() === "") continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue; // reason: BR-21, one unparsable line must not hide the other messages.
    }
    if (o?.type !== "assistant" || !Array.isArray(o.message?.content)) continue;
    for (const c of o.message.content) if (c?.type === "text" && typeof c.text === "string") out.push(c.text);
  }
  return out;
}

/** Size of the transcript before the run, so a --resume run only reads what this run appended (BR-21). */
export function sizeOf(path: string | null): number {
  try {
    return path === null ? 0 : statSync(path).size;
  } catch {
    return 0;
  }
}

export type Checked = { kind: "same" } | { kind: "report"; stdout: string; notice: string } | { kind: "unchecked"; why: string };

/**
 * BR-21, BR-22: decides what `delegate run` writes to stdout. `offset` is the transcript size before the
 * run; it only applies when the session id is the one that existed before (`startedId`).
 */
export function checkReport(stdout: string, env: Env, workDir: string, startedId: string, offset: number): Checked {
  let parsed: any;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { kind: "unchecked", why: "worker stdout is not JSON" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.result !== "string") {
    return { kind: "unchecked", why: "worker stdout has no string .result" };
  }
  const id = typeof parsed.session_id === "string" && parsed.session_id !== "" ? parsed.session_id : startedId;
  const path = findTranscript(env, workDir, id);
  if (path === null) return { kind: "unchecked", why: `no transcript found for session ${id}` };
  let texts: string[];
  try {
    const buf = readFileSync(path);
    texts = assistantTexts(buf.subarray(id === startedId ? Math.min(offset, buf.length) : 0).toString("utf8"));
  } catch (e) {
    return { kind: "unchecked", why: `cannot read ${path}: ${e instanceof Error ? e.message : String(e)}` };
  }
  const longest = texts.reduce((a, b) => (b.length > a.length ? b : a), "");
  const r = parsed.result.length;
  const l = longest.length;
  if (!(l >= MIN_REPORT && r < MAX_RESULT && l >= RATIO * r)) return { kind: "same" };
  const withReport = {
    ...parsed,
    delegate_report: longest,
    delegate_report_reason: `the last message has ${r} characters, the longest message of this run has ${l}`,
  };
  const eol = stdout.endsWith("\n") ? "\n" : "";
  return { kind: "report", stdout: JSON.stringify(withReport) + eol, notice: REPORT_NOTICE };
}
