import { existsSync } from "node:fs";
import { Exit, fail } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";
import { guardIgnored } from "./guard.ts";
import { configPath } from "./locate.ts";
import { loadConfig } from "./validate.ts";

/** `delegate check` (BR-4, BR-5): validate, then list profiles without their keys. */
export function check(root: string, io: Output): number {
  const path = configPath(root);
  if (!existsSync(path)) fail(Exit.config, `no config at ${path} (run: delegate init)`);
  guardIgnored(root);
  const cfg = loadConfig(path);
  for (const name of Object.keys(cfg.profiles).sort()) {
    const p = cfg.profiles[name]!;
    io.out(`${name === cfg.default ? "* " : "  "}${name}\tmodel=${p.model}\tbase_url=${p.base_url}`);
  }
  io.err(`config ok: ${path}`);
  return Exit.ok;
}
