import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadProjectConfig } from "../profiles/check.ts";
import { configPath, projectRoot } from "../profiles/locate.ts";
import { type Lane, type Profile, isSubscription } from "../profiles/validate.ts";
import { DelegateError } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";

export const HOOK_EVENTS = ["session-start", "pre-agent"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

// reason: BR-13, the installed location (C-4 puts the binary there), so the hint works in any session.
const CHECK_CMD = "~/.claude/skills/delegate/bin/delegate check";

type Env = Record<string, string | undefined>;

/** What the hook sees in this project, before deciding anything. */
type State =
  | { kind: "worker"; profile: string }
  | { kind: "off" }
  | { kind: "routed"; profiles: [string, Profile][]; default: string | undefined; lanes: [string, Lane][] }
  | { kind: "broken"; problems: string };

/** BR-12 rule 3: only a boolean false in a JSON object turns routing off. */
function routingDisabled(path: string): boolean {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof raw === "object" && raw !== null && !Array.isArray(raw) && (raw as Record<string, unknown>)["route_agent_tool"] === false;
  } catch {
    return false;
  }
}

function state(env: Env, cwd: string): State {
  if (env["CLAUDE_DELEGATE_CHILD"]) return { kind: "worker", profile: env["CLAUDE_DELEGATE_PROFILE"] || "?" };
  const root = projectRoot(undefined, env, cwd);
  const path = configPath(root);
  if (!existsSync(path) || routingDisabled(path)) return { kind: "off" };
  try {
    const { config } = loadProjectConfig(root);
    const byName = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);
    return { kind: "routed", profiles: Object.entries(config.profiles).sort(byName), default: config.default, lanes: Object.entries(config.lanes ?? {}).sort(byName) };
  } catch (e) {
    if (e instanceof DelegateError) return { kind: "broken", problems: e.message };
    throw e;
  }
}

function denyReason(s: State): string | null {
  switch (s.kind) {
    case "off":
      return null;
    case "worker":
      return "You are a delegated worker: do this work yourself instead of spawning subagents.";
    case "routed":
      return (
        "This project routes subagent work through delegate (.claude/delegate.local.json exists): load the delegate " +
        'skill and use `delegate run` instead of the Agent tool. To allow the Agent tool here, set "route_agent_tool": false in that config.'
      );
    case "broken":
      return (
        `This project routes subagent work through delegate, but its config has problems:\n${s.problems}\n` +
        `Fix them (check with: ${CHECK_CMD}), then use \`delegate run\`; or set "route_agent_tool": false to allow the Agent tool.`
      );
  }
}

/** One line per lane (BR-13). */
const laneLine = ([name, l]: [string, Lane]): string => `- lane ${name} (profile ${l.profile ?? "default"})${l.description === undefined ? "" : `: ${l.description}`}`;

/** One line per profile for the main agent to choose from (BR-13). */
function profileLine([name, p]: [string, Profile]): string {
  const parts = isSubscription(p) ? ["subscription"] : [];
  if (p.model !== undefined) parts.push(`model ${p.model}`);
  if (p.effort !== undefined) parts.push(`effort ${p.effort}`);
  // reason: BR-13, these two decide how the profile is dispatched, so they belong in its line.
  if (p.max_concurrent !== undefined) parts.push(`at most ${p.max_concurrent} at once`);
  if (p.requires_reason === true) parts.push(`needs --why`);
  const source = parts.join(", ");
  return `- ${name} (${source})${p.description === undefined ? "" : `: ${p.description}`}`;
}

function sessionText(s: State, webFetchOpen: boolean): string | null {
  // reason: BR-13, the exception is stated only when BR-12 rule 0 would really let web-fetch through.
  const except = webFetchOpen ? " (except the built-in web-fetch subagent)" : "";
  switch (s.kind) {
    case "off":
      return null;
    case "worker":
      return `You are a delegated worker (delegate, profile ${s.profile}) started by another Claude session. Do the task yourself: the Agent tool${except} and further delegation are refused in this session.`;
    case "routed": {
      const needsWhy = s.profiles.some(([, p]) => p.requires_reason === true);
      const limited = s.profiles.some(([, p]) => p.max_concurrent !== undefined);
      return (
        "This project routes subagent work through the delegate skill (headless claude -p workers on the source each profile names: " +
        `a third-party provider or the owner's own subscription; config .claude/delegate.local.json): the Agent tool is blocked${except}. ` +
        "Load the delegate skill before dispatching work. Profiles:\n" +
        s.profiles.map(profileLine).join("\n") +
        `\ndefault: ${s.default ?? "none"}. For each task pick the profile whose description fits it and pass it as -p <name> to delegate run; ` +
        `if no description fits, use the default (no -p needed).` +
        // reason: BR-13, lanes are listed only when the config has them (BR-27, BR-28).
        (s.lanes.length > 0
          ? `\nLanes:\n${s.lanes.map(laneLine).join("\n")}\nWhen a task belongs to one of these lanes, dispatch it with --lane <name>: delegate resumes the lane's earlier session when it can and always adds the lane's brief. ` +
            `When a worker's report has a Lane lessons section, fold those lessons into the lane's brief or turn them into a check.`
          : "") +
        (needsWhy ? ` A profile marked needs --why is dispatched with --why "<reason>", quoting the part of its description that fits the task.` : "") +
        (limited ? ` A profile marked at most N at once lets only that many workers run; a further delegate run waits in a queue for a free slot, and delegate ps lists both.` : "") +
        ` Check the config with: ${CHECK_CMD}`
      );
    }
    case "broken":
      return `delegate: this project's config has problems, and the Agent tool stays blocked until they are fixed${except}:\n${s.problems}\nCheck with: ${CHECK_CMD}`;
  }
}

/**
 * BR-12 rule 0: the built-in web-fetch subagent only reads web pages, and is the only way a session
 * without a direct WebFetch tool can read one. A custom agent defined under the same name may carry
 * other tools, so any such definition (project or HOME) keeps it blocked. Unreadable input does not count.
 */
function isBuiltInWebFetch(input: string, env: Env, cwd: string): boolean {
  let raw: unknown;
  try {
    raw = JSON.parse(input);
  } catch {
    return false;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const toolInput = (raw as Record<string, unknown>)["tool_input"];
  if (typeof toolInput !== "object" || toolInput === null) return false;
  if ((toolInput as Record<string, unknown>)["subagent_type"] !== "web-fetch") return false;
  return !customWebFetchDefined(env, cwd);
}

/** BR-12 rule 0: a web-fetch agent defined in the project or under HOME replaces the built-in one. */
function customWebFetchDefined(env: Env, cwd: string): boolean {
  const home = env["HOME"];
  const definitions = [join(projectRoot(undefined, env, cwd), ".claude", "agents", "web-fetch.md")];
  if (home) definitions.push(join(home, ".claude", "agents", "web-fetch.md"));
  return definitions.some((d) => existsSync(d));
}

/** Whether BR-12 rule 0 lets the built-in web-fetch subagent through here; an error counts as no. */
function webFetchOpen(env: Env, cwd: string): boolean {
  try {
    return !customWebFetchDefined(env, cwd);
  } catch {
    return false;
  }
}

/** `delegate hook <event>` (BR-12, BR-13); always exits 0 so Claude Code reads the decision. */
export function hook(event: HookEvent, env: Env, cwd: string, io: Output, input = ""): number {
  if (event === "pre-agent") {
    try {
      if (isBuiltInWebFetch(input, env, cwd)) return 0;
    } catch {
      // reason: BR-12 rule 5, an unexpected error falls through to the normal decision, which blocks on errors.
    }
  }
  let s: State | { kind: "error"; message: string };
  try {
    s = state(env, cwd);
  } catch (e) {
    // reason: BR-12 rule 5 / P4, a failing hook must not let the Agent tool through, and
    // Claude Code treats a non-zero exit (other than 2) as "allow".
    s = { kind: "error", message: (e as Error).stack ?? String(e) };
  }
  if (event === "pre-agent") {
    const reason =
      s.kind === "error" ? `delegate hook internal error, so the Agent tool is blocked:\n${s.message}` : denyReason(s);
    if (reason !== null) {
      io.out(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
    }
  } else {
    const text =
      s.kind === "error" ? `delegate: internal error in the session-start hook; the Agent tool will be blocked:\n${s.message}` : sessionText(s, webFetchOpen(env, cwd));
    if (text !== null) io.out(text);
  }
  return 0;
}
