import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Exit, fail } from "../kernel/errors.ts";
import { git, inGitWorkTree } from "../kernel/git.ts";
import type { Output } from "../kernel/io.ts";
import { check } from "./check.ts";
import { CONFIG_REL, configPath } from "./locate.ts";
import { LOCAL_SETTINGS_REL, readSettings, withDelegateHooks, writeSettings } from "../routing/register.ts";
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

/** `delegate init` (BR-6, BR-16): copy the template into the project, keep it out of git, register the hooks. */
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

  // reason: BR-16, read before anything is written so a broken settings file leaves the project untouched.
  const settingsPath = join(root, LOCAL_SETTINGS_REL);
  const settings = readSettings(settingsPath, "delegate init");

  const target = configPath(root);
  const kept = existsSync(target) && !force;
  if (!kept) {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(template, target);
    chmodSync(target, 0o600);
    io.err(`delegate: wrote ${target}`);
  }
  excludeFromGit(root, CONFIG_REL, io);

  writeSettings(settingsPath, withDelegateHooks(settings));
  io.err(`delegate: registered the SessionStart and PreToolUse(Agent|Task) hooks in ${settingsPath}`);
  excludeFromGit(root, LOCAL_SETTINGS_REL, io);

  if (kept) fail(Exit.conflict, `${target} already exists and was kept (hooks are registered); pass --force to overwrite it`);
  return check(root, io);
}

/** Adds `/<rel>` to .git/info/exclude unless git already ignores it (BR-6, BR-16). */
function excludeFromGit(root: string, rel: string, io: Output): void {
  // reason: BR-6, .git/info/exclude is local to this machine, so no tracked project file
  // (such as .gitignore) changes and nothing about this personal setup gets committed.
  if (!inGitWorkTree(root) || git(root, ["check-ignore", "-q", rel]).ok) return;
  const exclude = git(root, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"]).out;
  mkdirSync(dirname(exclude), { recursive: true });
  const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  const sep = current === "" || current.endsWith("\n") ? "" : "\n";
  appendFileSync(exclude, `${sep}/${rel}\n`);
  io.err(`delegate: added /${rel} to ${exclude}`);
}
