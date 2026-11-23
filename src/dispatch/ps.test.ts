import { describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_REL, cli, configure, fakeClaude, goodConfig, repo, sh, startCli, tmp, waitFor } from "../kernel/testkit.ts";

type Cfg = Record<string, any>;

function setup(mutate?: (c: Cfg) => void) {
  const { root, home } = repo();
  const c = structuredClone(goodConfig) as Cfg;
  c["profiles"].sub = { subscription: true, requires_reason: true, description: "hard design, tricky debugging" };
  mutate?.(c);
  configure(root, home, c);
  const fake = fakeClaude();
  const ps = (extra: { env?: Record<string, string> } = {}) =>
    cli(["ps"], { cwd: root, home, ...(extra.env === undefined ? {} : { env: extra.env }) });
  const start = (args: string[], release: string, extra: { env?: Record<string, string>; cwd?: string } = {}) =>
    startCli(["run", ...args], { cwd: extra.cwd ?? root, home, env: { PATH: fake.path, FAKE_CLAUDE_RELEASE: release, ...extra.env } });
  return { root, home, fake, ps, start };
}

const lines = (stdout: string) => stdout.split("\n").filter((l) => l !== "");

describe("delegate ps", () => {
  it("BR-25: no run records means empty stdout and exit 0", () => {
    const s = setup();
    const r = s.ps();
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
  });

  it("BR-25: a running run is one tab-separated line with profile, name, session, pids, since and why", async () => {
    const s = setup();
    const release = join(tmp(), "release");
    const run = s.start(["-p", "sub", "-n", "w1", "--why", "hard design: C-27", "x"], release);
    try {
      await waitFor(() => s.ps().stdout !== "", "the run to appear");
      const line = lines(s.ps().stdout)[0]!;
      expect(line.startsWith("running\tsub\tw1\tsession=")).toBe(true);
      expect(line).toContain("\tpid=");
      expect(line).toContain("\tsince=");
      expect(line.endsWith("\twhy=hard design: C-27")).toBe(true);
      expect(line.split("\t")).toHaveLength(8);
      expect(line).toMatch(/\tsince=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/);
    } finally {
      writeFileSync(release, "");
      expect((await run.done).code).toBe(0);
    }
  });

  it("BR-25: without -n the name field is a dash; without a reason there is no why field", async () => {
    const s = setup();
    const release = join(tmp(), "release");
    const run = s.start(["-p", "cheap", "x"], release);
    try {
      await waitFor(() => s.ps().stdout !== "", "the run to appear");
      await waitFor(() => s.fake.alive() === 1, "the worker to start");
      const fields = lines(s.ps().stdout)[0]!.split("\t");
      expect(fields[0]).toBe("running");
      expect(fields[2]).toBe("-");
      expect(fields[5]).toMatch(/^worker=\d+$/);
      expect(fields.join("\t")).not.toContain("why=");
      expect(fields).toHaveLength(7);
    } finally {
      writeFileSync(release, "");
      await run.done;
    }
  });

  it("BR-25: running lines come first, then waiting lines in the order they started waiting", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const runningRelease = join(tmp(), "running");
    const bRelease = join(tmp(), "b");
    const cRelease = join(tmp(), "c");
    const running = s.start(["-p", "sub", "--why", "hard design", "x"], runningRelease);
    let b: ReturnType<typeof s.start> | undefined;
    let c2: ReturnType<typeof s.start> | undefined;
    try {
      await waitFor(() => s.fake.alive() === 1, "the occupying worker to start");
      b = s.start(["-p", "sub", "--why", "hard design", "--resume", "b1", "x"], bRelease);
      await waitFor(() => s.ps().stdout.includes("session=b1"), "b to queue");
      c2 = s.start(["-p", "sub", "--why", "hard design", "--resume", "c1", "x"], cRelease);
      await waitFor(() => s.ps().stdout.includes("session=c1"), "c to queue");
      const ls = lines(s.ps().stdout);
      expect(ls).toHaveLength(3);
      expect(ls[0]!.startsWith("running\tsub")).toBe(true);
      expect(ls[1]!.startsWith("waiting\tsub\t-\tsession=b1")).toBe(true);
      expect(ls[2]!.startsWith("waiting\tsub\t-\tsession=c1")).toBe(true);
    } finally {
      writeFileSync(runningRelease, "");
      writeFileSync(bRelease, "");
      writeFileSync(cRelease, "");
      await running.done;
      await b?.done;
      await c2?.done;
    }
  });

  it("BR-25: an ended run is no longer listed", async () => {
    const s = setup();
    const release = join(tmp(), "release");
    const run = s.start(["-p", "cheap", "x"], release);
    await waitFor(() => s.ps().stdout !== "", "the run to appear");
    writeFileSync(release, "");
    expect((await run.done).code).toBe(0);
    expect(s.ps().stdout).toBe("");
  });

  it("BR-25: a killed delegate whose worker is still running stays listed with the dead pid; when both are gone it is not", async () => {
    const s = setup();
    const release = join(tmp(), "release");
    const run = s.start(["-p", "cheap", "x"], release);
    const delegatePid = run.proc.pid;
    try {
      await waitFor(() => /worker=\d+/.test(s.ps().stdout), "the worker pid to be recorded");
      run.proc.kill("SIGKILL");
      await run.proc.exited;
      const line = lines(s.ps().stdout)[0]!;
      expect(line.startsWith("running\tcheap\t-\tsession=")).toBe(true);
      expect(line).toContain(`pid=${delegatePid}`);
      expect(line).toMatch(/\tworker=\d+\t/);

      writeFileSync(release, "");
      await waitFor(() => s.ps().stdout === "", "the orphan worker's record to be released");
    } finally {
      writeFileSync(release, "");
    }
  });

  it("BR-25: control characters in the session id are escaped so the field count stays", async () => {
    const s = setup();
    const release = join(tmp(), "release");
    const run = s.start(["-p", "cheap", "--resume", "a\tb", "x"], release);
    try {
      await waitFor(() => s.ps().stdout !== "", "the run to appear");
      const line = lines(s.ps().stdout)[0]!;
      expect(line).toContain("session=a\\u0009b");
      expect(line.split("\t")).toHaveLength(7);
    } finally {
      writeFileSync(release, "");
      await run.done;
    }
  });

  it("BR-25, BR-5: ps reads no config and skips the git check: a removed or tracked config does not change its answer", async () => {
    const s = setup();
    const release = join(tmp(), "release");
    const run = s.start(["-p", "cheap", "x"], release);
    try {
      await waitFor(() => s.ps().stdout !== "", "the run to appear");
      renameSync(join(s.root, CONFIG_REL), join(s.root, "moved.json"));
      expect(s.ps().code).toBe(0);
      expect(s.ps().stdout).toContain("session=");

      renameSync(join(s.root, "moved.json"), join(s.root, CONFIG_REL));
      sh(s.root, ["git", "add", "-f", CONFIG_REL], s.home);
      const tracked = s.ps();
      expect(tracked.code).toBe(0);
      expect(tracked.stdout).toContain("session=");
    } finally {
      writeFileSync(release, "");
      await run.done;
    }
  });

  it("BR-25: an unreadable records directory exits 4 naming the path, not as an empty list", () => {
    const { root, home } = repo();
    configure(root, home);
    const dir = join(home, ".claude", "delegate", "runs");
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o000);
    try {
      const r = cli(["ps"], { cwd: root, home });
      expect(r.code).toBe(4);
      expect(r.stderr).toContain("runs");
      expect(r.stdout).toBe("");
    } finally {
      chmodSync(dir, 0o700);
    }
  });

  it("BR-25: a worker dispatched from a linked worktree is listed from the main checkout", async () => {
    const s = setup();
    const wt = join(tmp(), "wt");
    sh(s.root, ["git", "worktree", "add", "-q", "-b", "side", wt], s.home);
    const release = join(tmp(), "release");
    const run = s.start(["-p", "cheap", "x"], release, { cwd: wt });
    try {
      await waitFor(() => s.fake.alive() === 1, "the worktree worker to start");
      await waitFor(() => s.ps().stdout !== "", "the run to appear");
      expect(lines(s.ps().stdout)[0]!.startsWith("running\tcheap")).toBe(true);
    } finally {
      writeFileSync(release, "");
      await run.done;
    }
  });

  it("BR-25: inside a worker ps still lists, exit 0", async () => {
    const s = setup();
    const release = join(tmp(), "release");
    const run = s.start(["-p", "cheap", "x"], release);
    try {
      await waitFor(() => s.ps().stdout !== "", "the run to appear");
      const r = s.ps({ env: { CLAUDE_DELEGATE_CHILD: "1" } });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("session=");
    } finally {
      writeFileSync(release, "");
      await run.done;
    }
  });
});
