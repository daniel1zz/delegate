import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { Exit, fail } from "../kernel/errors.ts";

export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORT_LEVELS)[number];

export type ModelAlias = "opus" | "sonnet" | "haiku" | "subagent";
export const MODEL_ALIASES: readonly ModelAlias[] = ["opus", "sonnet", "haiku", "subagent"];

interface ProfileCommon {
  description?: string;
  models?: Partial<Record<ModelAlias, string>>;
  effort?: Effort;
  timeout_ms?: number;
  permission_mode?: string;
  env?: Record<string, string | number>;
  extra_args?: string[];
  /** BR-23: `delegate run` must pass --why quoting a segment of description. */
  requires_reason?: boolean;
  /** BR-24: how many workers of this profile may run at once in one project. */
  max_concurrent?: number;
}

/**
 * The segments of a description (BR-4, BR-23): cut at 。！？；，、;,!? and at "." followed by
 * whitespace or the end, trim each, drop the empty ones. Requires_reason needs at least one.
 */
export function descriptionSegments(description: string): string[] {
  const out: string[] = [];
  let current = "";
  for (let i = 0; i < description.length; i++) {
    const ch = description[i]!;
    if ("。！？；，、;,!?".includes(ch)) {
      out.push(current);
      current = "";
      continue;
    }
    if (ch === "." && (i + 1 === description.length || /\s/.test(description[i + 1]!))) {
      out.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out.map((s) => s.trim()).filter((s) => s !== "");
}

/** BR-23 rejects these in --why, so a segment holding one can never be quoted. */
export const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** The description segments a --why could quote (BR-4, BR-23). */
export const quotableSegments = (description: string): string[] => descriptionSegments(description).filter((s) => !CONTROL_CHARS.test(s));

/** A profile on a third-party Anthropic-compatible provider (BR-4, BR-9). */
export interface ProviderProfile extends ProfileCommon {
  subscription?: false;
  base_url: string;
  api_key: string;
  model: string;
  auth_header?: "bearer" | "x-api-key";
}

/** A profile on the owner's own Claude subscription (D-2, BR-20). */
export interface SubscriptionProfile extends ProfileCommon {
  subscription: true;
  model?: string;
}

export type Profile = ProviderProfile | SubscriptionProfile;

export const isSubscription = (p: Profile): p is SubscriptionProfile => p.subscription === true;

/** A lane (D-5, BR-27, BR-28): one kind of task, with its brief and an optional default profile. */
export interface Lane {
  brief: string;
  profile?: string;
  description?: string;
  /** BR-27: resume the lane's earlier session only while its context is below this share; 0 never resumes. */
  resume_below?: number;
}

/** BR-27: a lane that does not write resume_below resumes below half the context window. */
export const DEFAULT_RESUME_BELOW = 0.5;

/** BR-4, BR-28: the largest brief, in bytes, that goes into the worker's system prompt. */
export const MAX_BRIEF_BYTES = 32768;

/** BR-4: lane names appear in tab-separated output and in --lane, so they keep to these characters. */
export const LANE_NAME = /^[A-Za-z0-9_-]+$/;

export interface Config {
  profiles: Record<string, Profile>;
  lanes?: Record<string, Lane>;
  default?: string;
  permission_mode?: string;
  route_agent_tool?: boolean;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNonEmptyString = (v: unknown): v is string => typeof v === "string" && v !== "";

function profileProblems(name: string, p: unknown): string[] {
  const at = `profile "${name}"`;
  if (!isObject(p)) return [`${at} is not an object`];
  const out: string[] = [];
  const sub = p["subscription"];
  if (sub !== undefined && typeof sub !== "boolean") out.push(`${at}: "subscription" must be true or false`);
  const d = p["description"];
  if (d !== undefined && !(isNonEmptyString(d) && !/[\r\n]/.test(d))) {
    out.push(`${at}: "description" must be a non-empty string on one line`);
  }
  if (sub === true) {
    // reason: D-2, a subscription profile uses the owner's login; a provider address or key there is a mistake.
    for (const field of ["base_url", "api_key", "auth_header"]) {
      if (p[field] !== undefined) out.push(`${at}: "${field}" is not allowed in a subscription profile`);
    }
    if (p["model"] !== undefined && !isNonEmptyString(p["model"])) out.push(`${at}: "model" must be a non-empty string`);
  } else {
    for (const field of ["base_url", "api_key", "model"]) {
      if (!isNonEmptyString(p[field])) out.push(`${at}: "${field}" is missing or not a non-empty string`);
    }
  }
  if (sub !== true && p["auth_header"] !== undefined && p["auth_header"] !== "bearer" && p["auth_header"] !== "x-api-key") {
    out.push(`${at}: "auth_header" must be "bearer" or "x-api-key"`);
  }
  const models = p["models"];
  if (models !== undefined) {
    if (!isObject(models)) out.push(`${at}: "models" must be an object`);
    else {
      for (const [k, v] of Object.entries(models)) {
        if (!(MODEL_ALIASES as readonly string[]).includes(k)) {
          out.push(`${at}: "models.${k}" is not one of ${MODEL_ALIASES.join(", ")}`);
        } else if (!isNonEmptyString(v)) out.push(`${at}: "models.${k}" must be a non-empty string`);
      }
    }
  }
  const effort = p["effort"];
  if (effort !== undefined && !(EFFORT_LEVELS as readonly unknown[]).includes(effort)) {
    out.push(`${at}: "effort" must be one of ${EFFORT_LEVELS.join(", ")}`);
  }
  const t = p["timeout_ms"];
  if (t !== undefined && !(typeof t === "number" && Number.isInteger(t) && t > 0)) {
    out.push(`${at}: "timeout_ms" must be a positive integer`);
  }
  const requires = p["requires_reason"];
  if (requires !== undefined && typeof requires !== "boolean") {
    out.push(`${at}: "requires_reason" must be true or false`);
  }
  if (requires === true && (typeof d !== "string" || quotableSegments(d).length === 0)) {
    // reason: BR-4 / BR-23, --why has to quote a segment and cannot hold control characters,
    // so at least one segment must be free of them.
    out.push(`${at}: "requires_reason": true needs a "description" that --why can quote (at least one segment without control characters)`);
  }
  const max = p["max_concurrent"];
  if (max !== undefined && !(typeof max === "number" && Number.isInteger(max) && max > 0)) {
    out.push(`${at}: "max_concurrent" must be a positive integer`);
  }
  if (p["permission_mode"] !== undefined && !isNonEmptyString(p["permission_mode"])) {
    out.push(`${at}: "permission_mode" must be a non-empty string`);
  }
  const env = p["env"];
  if (env !== undefined) {
    if (!isObject(env)) out.push(`${at}: "env" must be an object`);
    else {
      for (const [k, v] of Object.entries(env)) {
        if (typeof v !== "string" && typeof v !== "number") out.push(`${at}: "env.${k}" must be a string or number`);
      }
    }
  }
  const extra = p["extra_args"];
  if (extra !== undefined && !(Array.isArray(extra) && extra.every((a) => typeof a === "string"))) {
    out.push(`${at}: "extra_args" must be an array of strings`);
  }
  return out;
}

function laneProblems(name: string, l: unknown, profiles: unknown): string[] {
  const at = `lane "${name}"`;
  const out: string[] = [];
  if (!LANE_NAME.test(name)) out.push(`${at}: a lane name is letters, digits, - and _ only`);
  if (!isObject(l)) return [...out, `${at} is not an object`];
  // reason: BR-4, the brief file itself is checked by delegate check and by run --lane for the chosen lane (BR-28), not here.
  if (!isNonEmptyString(l["brief"])) out.push(`${at}: "brief" is missing or not a non-empty string`);
  const prof = l["profile"];
  if (prof !== undefined && !(typeof prof === "string" && isObject(profiles) && Object.hasOwn(profiles, prof))) {
    out.push(`${at}: "profile" must name one of the profiles`);
  }
  const d = l["description"];
  if (d !== undefined && !(isNonEmptyString(d) && !/[\r\n]/.test(d))) out.push(`${at}: "description" must be a non-empty string on one line`);
  const r = l["resume_below"];
  if (r !== undefined && !(typeof r === "number" && Number.isFinite(r) && r >= 0 && r <= 1)) {
    out.push(`${at}: "resume_below" must be a number from 0 to 1`);
  }
  return out;
}

/** Where a lane's brief lives: relative paths are taken from the project root (BR-3, BR-4). */
export const briefPath = (root: string, lane: Lane): string => (isAbsolute(lane.brief) ? lane.brief : resolve(root, lane.brief));

/** Reads a lane's brief for the system prompt (BR-28); undefined content means a problem, described in `problem`. */
export function readBrief(root: string, lane: Lane): { text: string } | { problem: string } {
  const path = briefPath(root, lane);
  let bytes: Buffer;
  try {
    if (!statSync(path).isFile()) return { problem: `${path} is not a regular file` };
    bytes = readFileSync(path);
  } catch (e) {
    return { problem: `cannot read ${path}: ${(e as Error).message}` };
  }
  if (bytes.length > MAX_BRIEF_BYTES) return { problem: `${path} is ${bytes.length} bytes, more than ${MAX_BRIEF_BYTES}` };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { problem: `${path} is not valid UTF-8` };
  }
}

/** BR-4: delegate check also checks every lane's brief file. */
export function briefProblems(root: string, cfg: Config): string[] {
  const out: string[] = [];
  for (const [name, lane] of Object.entries(cfg.lanes ?? {})) {
    const r = readBrief(root, lane);
    if ("problem" in r) out.push(`lane "${name}": "brief": ${r.problem}`);
  }
  return out;
}

/** Every problem of a parsed config, one message each (BR-4); empty when it is valid. */
export function configProblems(raw: unknown): string[] {
  if (!isObject(raw)) return ["the config is not a JSON object"];
  const out: string[] = [];
  const profiles = raw["profiles"];
  if (!isObject(profiles) || Object.keys(profiles).length === 0) {
    out.push(`"profiles" must be an object with at least one profile`);
  } else {
    for (const [name, p] of Object.entries(profiles)) out.push(...profileProblems(name, p));
  }
  const def = raw["default"];
  if (def !== undefined && !(typeof def === "string" && isObject(profiles) && Object.hasOwn(profiles, def))) {
    out.push(`"default" must name one of the profiles`);
  }
  if (raw["permission_mode"] !== undefined && !isNonEmptyString(raw["permission_mode"])) {
    out.push(`"permission_mode" must be a non-empty string`);
  }
  if (raw["route_agent_tool"] !== undefined && typeof raw["route_agent_tool"] !== "boolean") {
    out.push(`"route_agent_tool" must be true or false`);
  }
  const lanes = raw["lanes"];
  if (lanes !== undefined) {
    if (!isObject(lanes)) out.push(`"lanes" must be an object`);
    else for (const [name, l] of Object.entries(lanes)) out.push(...laneProblems(name, l, profiles));
  }
  return out;
}

/** Reads a JSON file; a missing file or invalid JSON is a config error (BR-1). */
export function readJson(path: string, missingHint: string): unknown {
  if (!existsSync(path)) fail(Exit.config, `no config at ${path} (${missingHint})`);
  const text = readFileSync(path, "utf8");
  try {
    return JSON.parse(text);
  } catch (e) {
    return fail(Exit.config, `${path} is not valid JSON: ${(e as Error).message}`);
  }
}

/** Reads and validates a config, failing with every problem listed (BR-4). */
export function loadConfig(path: string): Config {
  const raw = readJson(path, "run: delegate init");
  const problems = configProblems(raw);
  if (problems.length > 0) fail(Exit.config, [`invalid config ${path}:`, ...problems].join("\n"));
  return raw as Config;
}
