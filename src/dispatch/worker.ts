// Pure parts of `delegate run`: which profile, which environment, which command line.
import type { Config, Profile } from "../config/validate.ts";
import { Exit, fail } from "../kernel/errors.ts";

export type Env = Record<string, string | undefined>;

/** Chooses the profile (BR-8): --profile, else the config's default. */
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

/** The provider variables (BR-9): also written into the --settings file. */
export function providerEnv(p: Profile): Record<string, string> {
  const m = p.models ?? {};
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
  if (p.timeout_ms !== undefined) env["API_TIMEOUT_MS"] = String(p.timeout_ms);
  for (const [k, v] of Object.entries(p.env ?? {})) env[k] = String(v);
  return env;
}

/** Where the worker records the owner's original environment (BR-9, BR-17). */
export const OWNER_ENV = "CLAUDE_DELEGATE_OWNER_ENV";

/** The worker process's whole environment (BR-9), plus the record `delegate as-owner` restores (BR-17). */
export function workerEnv(parent: Env, provider: Record<string, string>, profileName: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parent)) if (v !== undefined) env[k] = v;
  for (const k of INHERITED_CREDENTIALS) delete env[k];
  // reason: BR-17, every variable this function sets or deletes is recorded with its parent value,
  // absent meaning null, so as-owner can undo exactly these changes and nothing else.
  const changed = [...new Set<string>([...INHERITED_CREDENTIALS, ...Object.keys(provider), "CLAUDE_DELEGATE_CHILD", "CLAUDE_DELEGATE_PROFILE"])].sort();
  const owner: Record<string, string | null> = {};
  for (const k of changed) owner[k] = parent[k] === undefined ? null : parent[k];
  return {
    ...env,
    ...provider,
    CLAUDE_DELEGATE_CHILD: "1",
    CLAUDE_DELEGATE_PROFILE: profileName,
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
): string[] {
  const args = ["-p", "--output-format", "json", "--permission-mode", mode, "--model", p.model, "--settings", settingsFile];
  args.push(...(session.resumed ? ["--resume", session.id] : ["--session-id", session.id]));
  if (req.name !== undefined) args.push("-n", req.name);
  if (req.worktree !== undefined) args.push("-w", req.worktree);
  // reason: BR-10, the failure guidance applies to every worker; -r only adds who to message.
  args.push("--append-system-prompt", workerPrompt(req.reportTo));
  args.push(...(p.extra_args ?? []));
  // reason: BR-10, a prompt starting with "-" must not be read as a claude option.
  args.push("--", req.prompt);
  return args;
}
