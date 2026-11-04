import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Exit, fail } from "../kernel/errors.ts";
import { git } from "../kernel/git.ts";

export const CONFIG_REL = ".claude/delegate.local.json";

/** The project root whose config delegate uses (BR-3). */
export function projectRoot(option: string | undefined, env: Record<string, string | undefined>, cwd: string): string {
  if (option !== undefined) {
    if (!existsSync(option) || !statSync(option).isDirectory()) {
      fail(Exit.env, `--project directory does not exist: ${option}`);
    }
    return resolve(cwd, option);
  }
  const fromEnv = env["CLAUDE_PROJECT_DIR"];
  if (fromEnv) return fromEnv;
  // reason: BR-3, the config is gitignored so linked worktrees lack it; the common
  // git dir's parent is the main checkout even when cwd is a linked worktree.
  const common = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common.ok) return dirname(common.out);
  return cwd;
}

export function configPath(root: string): string {
  return join(root, CONFIG_REL);
}
