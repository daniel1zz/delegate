import { describe, expect, it } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli, configure, fakeClaude, goodConfig, repo, startCli, tmp, waitFor } from "../kernel/testkit.ts";

type Cfg = Record<string, any>;

/** cheap needs no reason; sub requires one and runs on the subscription. */
function setup(mutate?: (c: Cfg) => void) {
  const { root, home } = repo();
  const c = structuredClone(goodConfig) as Cfg;
  c["profiles"].sub = { subscription: true, requires_reason: true, description: "hard design, tricky debugging" };
  mutate?.(c);
  configure(root, home, c);
  const fake = fakeClaude();
  const go = (args: string[]) => cli(["run", ...args], { cwd: root, home, env: { PATH: fake.path } });
  return { root, home, fake, go };
}

describe("dispatch reason", () => {
  it("BR-23: a requires_reason profile without --why exits 2, names the profile and prints its description; no worker", () => {
    const s = setup();
    const r = s.go(["-p", "sub", "x"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("--why");
    expect(r.stderr).toContain("hard design, tricky debugging");
    expect(s.fake.called()).toBe(false);
  });

  it("BR-23: an empty or blank --why is not a reason", () => {
    for (const why of ["", "   "]) {
      const s = setup();
      const r = s.go(["-p", "sub", "--why", why, "x"]);
      expect(r.code).toBe(2);
      expect(s.fake.called()).toBe(false);
    }
  });

  it("BR-23: a reason quoting no segment is refused and every segment is listed on its own line", () => {
    const s = setup();
    const r = s.go(["-p", "sub", "--why", "design C-27", "x"]);
    expect(r.code).toBe(2);
    const lines = r.stderr.split("\n");
    expect(lines).toContain("delegate: hard design");
    expect(lines).toContain("delegate: tricky debugging");
    expect(s.fake.called()).toBe(false);
  });

  it("BR-23: quoting a segment is case sensitive", () => {
    const s = setup();
    expect(s.go(["-p", "sub", "--why", "Hard design: C-27", "x"]).code).toBe(2);
    expect(s.fake.called()).toBe(false);
  });

  it("BR-23: a reason quoting a segment starts the worker; stderr has `delegate: why=` trimmed, right after the session line", () => {
    const s = setup();
    const r = s.go(["-p", "sub", "--why", "  hard design: C-27 的规则  ", "x"]);
    expect(r.code).toBe(0);
    const lines = r.stderr.split("\n");
    expect(lines[0]!.startsWith("delegate: profile=sub")).toBe(true);
    expect(lines[1]).toBe("delegate: why=hard design: C-27 的规则");
    // reason: BR-23, --why is delegate's own option, never passed on to the worker.
    expect(s.fake.read().argv.join("\n")).not.toContain("hard design");
    expect(JSON.stringify(s.fake.read().env)).not.toContain("hard design");
  });

  it("BR-23: --resume is checked like a new session", () => {
    const s = setup();
    expect(s.go(["-p", "sub", "--resume", "abc", "x"]).code).toBe(2);
    expect(s.fake.called()).toBe(false);
  });

  it("BR-23: a profile without requires_reason runs without --why, and with a reason quoting nothing", () => {
    const without = setup();
    expect(without.go(["-p", "cheap", "x"]).code).toBe(0);
    expect(without.go(["-p", "cheap", "x"]).stderr).not.toContain("why=");

    const withReason = setup();
    const r = withReason.go(["-p", "cheap", "--why", "录帧", "x"]);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("delegate: why=录帧");
  });

  it("BR-23: control characters in --why are a usage error for every profile", () => {
    for (const why of ["a\nb", "a\tb"]) {
      const s = setup();
      const r = s.go(["-p", "cheap", "--why", why, "x"]);
      expect(r.code).toBe(2);
      expect(s.fake.called()).toBe(false);
    }
  });

  it("BR-23: a broken config exits 3 before the reason is checked", () => {
    const s = setup((c) => delete c["profiles"].strong.api_key);
    const r = s.go(["-p", "sub", "x"]);
    expect(r.code).toBe(3);
    expect(s.fake.called()).toBe(false);
  });

  it("BR-23: a missing reason exits 2 at once even when the profile's slots are full; nothing waits", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const release = join(tmp(), "release");
    const busy = startCli(["run", "-p", "sub", "--why", "hard design", "x"], {
      cwd: s.root,
      home: s.home,
      env: { PATH: s.fake.path, FAKE_CLAUDE_RELEASE: release },
    });
    try {
      await waitFor(() => s.fake.alive() === 1, "the occupying worker to start");
      const r = s.go(["-p", "sub", "x"]);
      expect(r.code).toBe(2);
      expect(r.stderr).not.toContain("waiting");
    } finally {
      writeFileSync(release, "");
      expect((await busy.done).code).toBe(0);
    }
  });
});
