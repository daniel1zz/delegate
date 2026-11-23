// Pure parts of `delegate run`: which profile, which environment, which command line.
import { type Config, type Profile, isSubscription } from "../profiles/validate.ts";
import { Exit, fail } from "../kernel/errors.ts";

export type Env = Record<string, string | undefined>;

/** Chooses the profile (BR-8): --profile (or, from the caller, the lane's profile), else the config's default. */
export function chooseProfile(cfg: Config, requested: string | undefined): { name: string; profile: Profile } {
  const name = requested ?? cfg.default;
  if (name === undefined) {
    fail(Exit.config, `no --profile given and the config has no "default"; pass --profile or set "default"`);
  }
  // reason: BR-8, a plain index would find Object.prototype members such as "constructor".
  const profile = Object.hasOwn(cfg.profiles, name) ? cfg.profiles[name] : undefined;
  if (profile === undefined) {
    fail(Exit.config, `profile "${name}" not found; have: ${Object.keys(cfg.profiles).sort().join(", ")}`);
  }
  return { name, profile };
}

// reason: BR-9 / P1, inherited credentials or provider switches would otherwise win over the
// configured provider (an API key beats a bearer token; Bedrock/Vertex/Foundry flags reroute
// everything; with none set the subscription login is used).
export const INHERITED_CREDENTIALS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
] as const;

// reason: BR-20 / D-2, a subscription worker keeps the owner's OAuth login and drops only what
// would send it to a third party or another cloud.
const SUBSCRIPTION_STRIPPED = INHERITED_CREDENTIALS.filter((k) => k !== "CLAUDE_CODE_OAUTH_TOKEN");

/** The inherited variables the worker must not see (BR-9, BR-20). */
export function strippedVariables(p: Profile): readonly string[] {
  return isSubscription(p) ? SUBSCRIPTION_STRIPPED : INHERITED_CREDENTIALS;
}

/** The provider variables (BR-9, BR-20): also written into the --settings file. */
export function providerEnv(p: Profile): Record<string, string> {
  const m = p.models ?? {};
  if (isSubscription(p)) {
    // reason: BR-20, unset aliases keep the subscription's own defaults instead of all becoming one model.
    const env: Record<string, string> = {};
    if (p.model !== undefined) env["ANTHROPIC_MODEL"] = p.model;
    if (m.opus !== undefined) env["ANTHROPIC_DEFAULT_OPUS_MODEL"] = m.opus;
    if (m.sonnet !== undefined) env["ANTHROPIC_DEFAULT_SONNET_MODEL"] = m.sonnet;
    if (m.haiku !== undefined) {
      env["ANTHROPIC_DEFAULT_HAIKU_MODEL"] = m.haiku;
      env["ANTHROPIC_SMALL_FAST_MODEL"] = m.haiku;
    }
    if (m.subagent !== undefined) env["CLAUDE_CODE_SUBAGENT_MODEL"] = m.subagent;
    return withCommon(env, p);
  }
  // reason: BR-9, every model alias Claude Code may use internally (opus/sonnet/haiku,
  // subagents, background tasks) must name a model this provider serves.
  const env: Record<string, string> = {
    ANTHROPIC_BASE_URL: p.base_url,
    ...(p.auth_header === "x-api-key" ? { ANTHROPIC_API_KEY: p.api_key } : { ANTHROPIC_AUTH_TOKEN: p.api_key }),
    ANTHROPIC_MODEL: p.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: m.opus ?? p.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: m.sonnet ?? p.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: m.haiku ?? p.model,
    ANTHROPIC_SMALL_FAST_MODEL: m.haiku ?? p.model,
    CLAUDE_CODE_SUBAGENT_MODEL: m.subagent ?? p.model,
  };
  return withCommon(env, p);
}

function withCommon(env: Record<string, string>, p: Profile): Record<string, string> {
  if (p.timeout_ms !== undefined) env["API_TIMEOUT_MS"] = String(p.timeout_ms);
  for (const [k, v] of Object.entries(p.env ?? {})) env[k] = String(v);
  return env;
}

/** What canon accepts as a worker name in CANON_SUBAGENT (canon BR-2495). */
export const CANON_NAME = /^[A-Za-z0-9_-]+$/;

/**
 * The name canon records the worker under (BR-9): its `-n` name, which the owner knows before the worker starts and can
 * delegate a change to; without one, a name from its session id, stable for one worker session so a resumed worker keeps it.
 */
export const workerName = (sessionId: string, name?: string): string => name ?? `delegate-${sessionId.replace(/[^A-Za-z0-9]/g, "").slice(0, 8)}`;

/** Where the worker records the owner's original environment (BR-9, BR-17). */
export const OWNER_ENV = "CLAUDE_DELEGATE_OWNER_ENV";

/** The worker process's whole environment (BR-9), plus the record `delegate as-owner` restores (BR-17). */
export function workerEnv(
  parent: Env,
  provider: Record<string, string>,
  profileName: string,
  stripped: readonly string[],
  workerName: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parent)) if (v !== undefined) env[k] = v;
  for (const k of stripped) delete env[k];
  // reason: BR-17, every variable this function sets or deletes is recorded with its parent value,
  // absent meaning null, so as-owner can undo exactly these changes and nothing else.
  const changed = [...new Set<string>([...stripped, ...Object.keys(provider), "CLAUDE_DELEGATE_CHILD", "CLAUDE_DELEGATE_PROFILE", "CANON_SUBAGENT", "CANON_WORKER_PROFILE"])].sort();
  const owner: Record<string, string | null> = {};
  for (const k of changed) owner[k] = parent[k] === undefined ? null : parent[k];
  return {
    ...env,
    ...provider,
    CLAUDE_DELEGATE_CHILD: "1",
    CLAUDE_DELEGATE_PROFILE: profileName,
    // reason: BR-9, canon records the worker's claims and landings under this name instead of the session that started it
    CANON_SUBAGENT: workerName,
    // reason: BR-9, canon reads the profile a worker was started with from this variable at its session start, to tell a worker that may design (canon BR-2633)
    CANON_WORKER_PROFILE: profileName,
    [OWNER_ENV]: JSON.stringify(owner),
  };
}

export interface RunRequest {
  prompt: string;
  profile?: string | undefined;
  name?: string | undefined;
  worktree?: string | undefined;
  reportTo?: string | undefined;
  resume?: string | undefined;
  cwd?: string | undefined;
  /** BR-23: why this profile fits the task; checked against its description, never passed to the worker. */
  why?: string | undefined;
  /** BR-27: the lane of this task. */
  lane?: string | undefined;
  /** BR-27: start a new session in the lane even when the earlier one could be resumed. */
  forceNew?: boolean | undefined;
}

export function permissionMode(cfg: Config, p: Profile): string {
  return p.permission_mode ?? cfg.permission_mode ?? "bypassPermissions";
}

/** The worker's system prompt (BR-10, BR-19): how its result comes back and what to do on a repeated failure. */
export function workerPrompt(session: string | undefined): string {
  const who =
    session === undefined
      ? `You are a delegated worker.`
      : `You are a delegated worker started by the Claude session named "${session}". ` +
        `If you are blocked or need a decision, send it to that session with SendMessage (to: "${session}") ` +
        `and keep working on whatever does not depend on the answer. Your final reply is returned to that ` +
        `session automatically: do not SendMessage the final result.`;
  // reason: BR-19, without -r there is no session name to message, so the report goes in the final reply.
  const report =
    session === undefined
      ? `stop retrying and report it in your final reply`
      : `stop retrying and send it to the session that started you with SendMessage (to: "${session}")`;
  return (
    `${who} When the same failure (the same test, the same landing refusal reason, the same timeout or error) ` +
    `happens twice in a row, ${report}: the command that failed, the main points of both outputs, what you ` +
    `think the cause is, and what you plan to do next. Never work around it by loosening a timeout, raising ` +
    `a retry count, or skipping or disabling a check.`
  );
}

/** The arguments after `claude` (BR-10); the prompt is last. */
export function workerArgs(
  req: RunRequest,
  p: Profile,
  mode: string,
  settingsFile: string,
  session: { id: string; resumed: boolean },
  laneNote?: string,
): string[] {
  const args = ["-p", "--output-format", "json", "--permission-mode", mode];
  // reason: BR-20, a subscription profile without a model runs on the subscription's default model.
  if (p.model !== undefined) args.push("--model", p.model);
  args.push("--settings", settingsFile);
  args.push(...(session.resumed ? ["--resume", session.id] : ["--session-id", session.id]));
  if (req.name !== undefined) args.push("-n", req.name);
  if (req.worktree !== undefined) args.push("-w", req.worktree);
  // reason: BR-10, the failure guidance applies to every worker; -r only adds who to message.
  // reason: BR-28, the lane's note joins the same, single --append-system-prompt.
  args.push("--append-system-prompt", workerPrompt(req.reportTo) + (laneNote ?? ""));
  // reason: BR-10, effort goes before extra_args so an --effort written there wins (claude takes the last one).
  if (p.effort !== undefined) args.push("--effort", p.effort);
  args.push(...(p.extra_args ?? []));
  // reason: BR-10, a prompt starting with "-" must not be read as a claude option.
  args.push("--", req.prompt);
  return args;
}
