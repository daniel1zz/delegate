import { Exit, fail } from "./errors.ts";

export interface GitResult {
  ok: boolean;
  out: string;
}

/** Runs `git -C cwd ...args`; a missing git binary is an environment error (BR-1). */
export function git(cwd: string, args: string[]): GitResult {
  if (Bun.which("git") === null) fail(Exit.env, "git not found on PATH");
  const r = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
  return { ok: r.exitCode === 0, out: r.stdout.toString().trim() };
}

export function inGitWorkTree(dir: string): boolean {
  return git(dir, ["rev-parse", "--is-inside-work-tree"]).ok;
}
