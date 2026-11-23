import { existsSync } from "node:fs";
import { Exit, fail } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";
import { guardIgnored } from "./guard.ts";
import { configPath } from "./locate.ts";
import { type Config, briefProblems, DEFAULT_RESUME_BELOW, isSubscription, loadConfig } from "./validate.ts";

/** The project's config after the git guard (BR-5) and full validation (BR-4); anything else exits. */
export function loadProjectConfig(root: string): { path: string; config: Config } {
  const path = configPath(root);
  if (!existsSync(path)) fail(Exit.config, `no config at ${path} (run: delegate init)`);
  guardIgnored(root);
  return { path, config: loadConfig(path) };
}

/** `delegate check` (BR-4, BR-5): validate, then list profiles without their keys. */
export function check(root: string, io: Output): number {
  const { path, config: cfg } = loadProjectConfig(root);
  // reason: BR-4, check is the one place every lane's brief file is read; run reads only the chosen lane's (BR-28).
  const briefs = briefProblems(root, cfg);
  // reason: BR-4, a broken brief refuses only its own lane (BR-28), so the message must not read as if every dispatch failed.
  if (briefs.length > 0) {
    fail(Exit.config, [`lane brief problems in ${path}:`, ...briefs, "only delegate run --lane <these lanes> is refused; every other dispatch still works"].join("\n"));
  }
  for (const name of Object.keys(cfg.profiles).sort()) {
    const p = cfg.profiles[name]!;
    const model = `model=${isSubscription(p) ? (p.model ?? "default") : p.model}`;
    const effort = p.effort === undefined ? "" : `\teffort=${p.effort}`;
    const limits = `${p.max_concurrent === undefined ? "" : `\tmax_concurrent=${p.max_concurrent}`}${p.requires_reason === true ? "\trequires_reason" : ""}`;
    const source = `${model}${effort}\t${isSubscription(p) ? "subscription" : `base_url=${p.base_url}`}${limits}`;
    const desc = p.description === undefined ? "" : `\tdescription=${p.description}`;
    io.out(`${name === cfg.default ? "* " : "  "}${name}\t${source}${desc}`);
  }
  for (const name of Object.keys(cfg.lanes ?? {}).sort()) {
    const l = cfg.lanes![name]!;
    const desc = l.description === undefined ? "" : `\tdescription=${l.description}`;
    io.out(`lane ${name}\tprofile=${l.profile ?? "default"}\tresume_below=${l.resume_below ?? DEFAULT_RESUME_BELOW}\tbrief=${l.brief}${desc}`);
  }
  io.err(`config ok: ${path}`);
  return Exit.ok;
}
