import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Exit, fail } from "../kernel/errors.ts";
import { git, inGitWorkTree } from "../kernel/git.ts";
import type { Output } from "../kernel/io.ts";
import { check } from "./check.ts";
import { CONFIG_REL, configPath } from "./locate.ts";
import { configProblems, readJson } from "./validate.ts";

const PLACEHOLDER = "FILL_ME";

const TEMPLATE_SKELETON = `{
  "default": "main",
  "profiles": {
    "main": {
      "base_url": "${PLACEHOLDER} (the provider's Anthropic-compatible endpoint)",
      "api_key": "${PLACEHOLDER}",
      "model": "${PLACEHOLDER}"
    }
  }
}
`;

export function templatePath(home: string): string {
  return join(home, ".claude", "delegate.template.json");
}

/** `delegate init` (BR-6): copy the user's template into the project and keep it out of git. */
export function init(root: string, home: string, force: boolean, io: Output): number {
  const template = templatePath(home);
  if (!existsSync(template)) {
    mkdirSync(dirname(template), { recursive: true });
    writeFileSync(template, TEMPLATE_SKELETON, { mode: 0o600 });
    fail(Exit.config, `created ${template}; replace every ${PLACEHOLDER} in it, then run delegate init again`);
  }
  if (readFileSync(template, "utf8").includes(PLACEHOLDER)) {
    fail(Exit.config, `template still has ${PLACEHOLDER} placeholders: ${template}`);
  }
  const problems = configProblems(readJson(template, "the template"));
  if (problems.length > 0) fail(Exit.config, [`invalid template ${template}:`, ...problems].join("\n"));

  const target = configPath(root);
  if (existsSync(target) && !force) fail(Exit.conflict, `${target} already exists; pass --force to overwrite it`);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(template, target);
  chmodSync(target, 0o600);
  io.err(`wrote ${target}`);

  // reason: BR-6, .git/info/exclude is local to this machine, so no tracked project file
  // (such as .gitignore) changes and nothing about this personal setup gets committed.
  if (inGitWorkTree(root) && !git(root, ["check-ignore", "-q", CONFIG_REL]).ok) {
    const exclude = git(root, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"]).out;
    mkdirSync(dirname(exclude), { recursive: true });
    const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    const sep = current === "" || current.endsWith("\n") ? "" : "\n";
    appendFileSync(exclude, `${sep}/${CONFIG_REL}\n`);
    io.err(`added /${CONFIG_REL} to ${exclude}`);
  }
  return check(root, io);
}
