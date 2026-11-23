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
  const start = env["CLAUDE_PROJECT_DIR"] || cwd;
  // reason: BR-3, the config is gitignored so linked worktrees lack it; the common git dir's
  // parent is the main checkout. CLAUDE_PROJECT_DIR is resolved too: a session started in a
  // linked worktree gets that worktree as its project dir.
  const common = git(start, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common.ok) return dirname(common.out);
  return start;
}

export function configPath(root: string): string {
  return join(root, CONFIG_REL);
}
