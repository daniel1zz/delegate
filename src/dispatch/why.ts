// BR-23: the --why reason. A profile marked requires_reason only starts when the reason
// quotes a segment of its description verbatim; the reason is never passed to the worker.
import { descriptionSegments, type Profile } from "../config/validate.ts";
import { Exit, fail } from "../kernel/errors.ts";

const CONTROL = /[\u0000-\u001f\u007f]/;

/** The trimmed reason to record, or undefined; fails with exit 2 when BR-23 is not met. */
export function checkReason(profileName: string, profile: Profile, raw: string | undefined): string | undefined {
  // reason: BR-23 item 1, control characters would break the one-line stderr record and `delegate ps`.
  if (raw !== undefined && CONTROL.test(raw)) {
    fail(Exit.usage, "--why must be one line without control characters (U+0000-U+001F, U+007F)");
  }
  const why = raw === undefined ? "" : raw.trim();
  if (profile.requires_reason !== true) return why === "" ? undefined : why;
  const description = profile.description ?? "";
  if (why === "") {
    fail(
      Exit.usage,
      [
        `profile "${profileName}" requires a reason: pass --why "<reason>" quoting the part of its description that fits this task`,
        `description: ${description}`,
      ].join("\n"),
    );
  }
  const segments = descriptionSegments(description);
  if (!segments.some((segment) => why.includes(segment))) {
    fail(
      Exit.usage,
      [`--why for profile "${profileName}" must quote part of its description verbatim; quote one of these lines:`, ...segments].join("\n"),
    );
  }
  return why;
}
