import { Exit, fail } from "../kernel/errors.ts";
import { git, inGitWorkTree } from "../kernel/git.ts";
import { CONFIG_REL } from "./locate.ts";

/** Refuses to go on while git could commit the config's API keys (BR-5). */
export function guardIgnored(root: string): void {
  if (!inGitWorkTree(root)) return;
  // reason: check-ignore reports a tracked file as not ignored, so tracked is checked first
  // to give the right fix.
  if (git(root, ["ls-files", "--error-unmatch", CONFIG_REL]).ok) {
    fail(Exit.refused, `${CONFIG_REL} is tracked by git but holds API keys; run: git -C '${root}' rm --cached ${CONFIG_REL}`);
  }
  if (!git(root, ["check-ignore", "-q", CONFIG_REL]).ok) {
    fail(
      Exit.refused,
      `${CONFIG_REL} is not ignored by git but holds API keys; add /${CONFIG_REL} to .gitignore or .git/info/exclude (delegate init does the latter)`,
    );
  }
}
