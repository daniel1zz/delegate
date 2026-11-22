import { describe, expect, it } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli, configure, fakeClaude, goodConfig, repo, startCli, tmp, waitFor } from "../kernel/testkit.ts";

type Cfg = Record<string, any>;

function setup(mutate?: (c: Cfg) => void) {
  const { root, home } = repo();
  const c = structuredClone(goodConfig) as Cfg;
  c["profiles"].sub = { subscription: true, requires_reason: true, description: "hard design, tricky debugging" };
  mutate?.(c);
  configure(root, home, c);
  const fake = fakeClaude();
  const go = (args: string[]) => cli(["run", ...args], { cwd: root, home, env: { PATH: fake.path } });
  const start = (args: string[], release: string, env: Record<string, string> = {}) =>
    startCli(["run", ...args], { cwd: root, home, env: { PATH: fake.path, FAKE_CLAUDE_RELEASE: release, ...env } });
  return { root, home, fake, go, start };
}

const ps = (s: { root: string; home: string }) => cli(["ps"], { cwd: s.root, home: s.home });

describe("resuming the same session", () => {
  it("BR-26: a running session cannot be resumed again: exit 5, the id and the holder's pid, no second worker", async () => {
    const s = setup();
    const release = join(tmp(), "release");
    const first = s.start(["-p", "cheap", "--resume", "abc", "x"], release);
    try {
      await waitFor(() => s.fake.alive() === 1, "the first resumed worker to start");
      const r = s.go(["-p", "cheap", "--resume", "abc", "x"]);
      expect(r.code).toBe(5);
      expect(r.stderr).toContain("abc");
      expect(r.stderr).toMatch(/pid \d+/);
      expect(s.fake.count()).toBe(1);
    } finally {
      writeFileSync(release, "");
      expect((await first.done).code).toBe(0);
    }
  });

  it("BR-26: a session that is still waiting for a slot cannot be resumed either, whatever profile it would use", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const busyRelease = join(tmp(), "busy");
    const queuedRelease = join(tmp(), "queued");
    const busy = s.start(["-p", "sub", "--why", "hard design", "x"], busyRelease);
    let queued: ReturnType<typeof s.start> | undefined;
    try {
      await waitFor(() => s.fake.alive() === 1, "the occupying worker to start");
      queued = s.start(["-p", "sub", "--resume", "abc", "--why", "hard design", "x"], queuedRelease);
      await waitFor(() => ps(s).stdout.includes("waiting\tsub") && ps(s).stdout.includes("session=abc"), "the resumed run to queue");
      const r = s.go(["-p", "cheap", "--resume", "abc", "x"]);
      expect(r.code).toBe(5);
      expect(r.stderr).toContain("abc");
      expect(s.fake.count()).toBe(1);
    } finally {
      writeFileSync(busyRelease, "");
      writeFileSync(queuedRelease, "");
      await busy.done;
      await queued!.done;
    }
  });

  it("BR-26: once the earlier run has ended the same id starts normally", () => {
    const s = setup();
    expect(s.go(["-p", "cheap", "--resume", "abc", "x"]).code).toBe(0);
    expect(s.go(["-p", "cheap", "--resume", "abc", "x"]).code).toBe(0);
    expect(s.fake.count()).toBe(2);
  });

  it("BR-26: two --resume of the same id started together: exactly one runs, the other exits 5", async () => {
    const s = setup();
    const release = join(tmp(), "release");
    const args = ["-p", "cheap", "--resume", "same", "x"];
    const a = s.start(args, release);
    const b = s.start(args, release);
    try {
      await waitFor(() => s.fake.alive() === 1, "one of the two resumed workers to start");
      writeFileSync(release, "");
      const codes = [(await a.done).code, (await b.done).code].sort();
      expect(codes).toEqual([0, 5]);
      expect(s.fake.count()).toBe(1);
    } finally {
      writeFileSync(release, "");
      await a.done;
      await b.done;
    }
  });

  it("BR-26: another project running the same id does not block this one", async () => {
    const other = setup();
    const release = join(tmp(), "release");
    const running = other.start(["-p", "cheap", "--resume", "abc", "x"], release);
    try {
      await waitFor(() => other.fake.alive() === 1, "the other project's worker to start");
      const s = setup();
      expect(s.go(["-p", "cheap", "--resume", "abc", "x"]).code).toBe(0);
    } finally {
      writeFileSync(release, "");
      await running.done;
    }
  });

  it("BR-26: the reason is checked before the session conflict", async () => {
    const s = setup();
    const release = join(tmp(), "release");
    const running = s.start(["-p", "cheap", "--resume", "abc", "x"], release);
    try {
      await waitFor(() => s.fake.alive() === 1, "the resumed worker to start");
      const r = s.go(["-p", "sub", "--resume", "abc", "x"]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("--why");
    } finally {
      writeFileSync(release, "");
      await running.done;
    }
  });
});
