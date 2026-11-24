import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Exit, fail } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";
import { templatePath } from "./init.ts";
import { configProblems } from "./validate.ts";

export interface ProviderOptions {
  baseUrl?: string | undefined;
  model?: string | undefined;
  authHeader?: string | undefined;
  description?: string | undefined;
  makeDefault: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function requiredOption(name: string, value: string | undefined): string {
  if (value === undefined) fail(Exit.usage, `provider set: --${name} is required`);
  if (value === "") fail(Exit.usage, `provider set: --${name} must not be empty`);
  return value;
}

function readTemplate(path: string): Record<string, unknown> {
  if (!existsSync(path)) return { profiles: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return fail(Exit.config, `${path} is not valid JSON: ${(e as Error).message}`);
  }
  if (!isObject(raw)) fail(Exit.config, `${path} is not a JSON object`);
  if (raw["profiles"] !== undefined && !isObject(raw["profiles"])) fail(Exit.config, `${path}: "profiles" is not an object`);
  return raw;
}

function writeTemplate(path: string, config: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.delegate-${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** `delegate provider set` (BR-30): upsert a third-party provider in the user template. */
export async function providerSet(home: string, name: string, options: ProviderOptions, readSecret: () => Promise<string>, io: Output): Promise<number> {
  if (name === "") fail(Exit.usage, "provider set: profile name must not be empty");
  const baseUrl = requiredOption("base-url", options.baseUrl);
  const model = requiredOption("model", options.model);
  if (options.description === "") fail(Exit.usage, "provider set: --description must not be empty");
  if (options.authHeader !== undefined && options.authHeader !== "bearer" && options.authHeader !== "x-api-key") {
    fail(Exit.usage, 'provider set: --auth-header must be "bearer" or "x-api-key"');
  }

  const path = templatePath(home);
  const current = readTemplate(path);
  const profiles = { ...((current["profiles"] ?? {}) as Record<string, unknown>) };
  const previous = Object.hasOwn(profiles, name) ? profiles[name] : undefined;
  if (previous !== undefined && !isObject(previous)) fail(Exit.config, `${path}: profile "${name}" is not an object`);
  const apiKey = await readSecret();
  if (apiKey === "") fail(Exit.config, "provider set: API key is empty; nothing was written");

  const profile: Record<string, unknown> = {
    ...(previous ?? {}),
    base_url: baseUrl,
    api_key: apiKey,
    model,
    ...(options.authHeader === undefined ? {} : { auth_header: options.authHeader }),
    ...(options.description === undefined ? {} : { description: options.description }),
  };
  // reason: BR-30, provider set deliberately converts a same-name subscription into a third-party profile.
  delete profile["subscription"];
  const wasEmpty = Object.keys(profiles).length === 0;
  // reason: BR-30, assignment to "__proto__" would change the prototype instead of creating a profile.
  Object.defineProperty(profiles, name, { value: profile, enumerable: true, writable: true, configurable: true });
  const next: Record<string, unknown> = { ...current, profiles };
  if (wasEmpty || options.makeDefault) next["default"] = name;

  const problems = configProblems(next);
  if (problems.length > 0) fail(Exit.config, [`invalid template ${path}:`, ...problems, "nothing was written"].join("\n"));
  if (JSON.stringify(next).includes("FILL_ME")) fail(Exit.config, `template still has FILL_ME placeholders: ${path}; nothing was written`);
  writeTemplate(path, next);
  io.err(`delegate: configured profile "${name}" in ${path}; run delegate init in each project`);
  return Exit.ok;
}
