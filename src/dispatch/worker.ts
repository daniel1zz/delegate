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

/** The worker process's whole environment (BR-9). */
export function workerEnv(parent: Env, provider: Record<string, string>, profileName: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parent)) if (v !== undefined) env[k] = v;
  for (const k of INHERITED_CREDENTIALS) delete env[k];
  return { ...env, ...provider, CLAUDE_DELEGATE_CHILD: "1", CLAUDE_DELEGATE_PROFILE: profileName };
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

export function reportToPrompt(session: string): string {
  return (
    `You are a delegated worker started by the Claude session named "${session}". ` +
    `If you are blocked or need a decision, send it to that session with SendMessage (to: "${session}") ` +
    `and keep working on whatever does not depend on the answer. Your final reply is returned to that ` +
    `session automatically: do not SendMessage the final result.`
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
  if (req.reportTo !== undefined) args.push("--append-system-prompt", reportToPrompt(req.reportTo));
  args.push(...(p.extra_args ?? []));
  // reason: BR-10, a prompt starting with "-" must not be read as a claude option.
  args.push("--", req.prompt);
  return args;
}
