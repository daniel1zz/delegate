import { describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_REL, cli, configure, fakeClaude, goodConfig, killQuietly, repo, sh, startCli, tmp, waitFor, writeJson } from "../kernel/testkit.ts";
import { projectRecordsDir } from "./runs.ts";

type Cfg = Record<string, any>;

/** A project whose `sub` profile takes its max_concurrent from the test; `cheap` is unlimited. */
function setup(mutate?: (c: Cfg) => void) {
  const { root, home } = repo();
  const c = structuredClone(goodConfig) as Cfg;
  c["profiles"].sub = { subscription: true, description: "hard design work" };
  mutate?.(c);
  configure(root, home, c);
  const fake = fakeClaude();
  let n = 0;
  const start = (args: string[], extra: { env?: Record<string, string>; cwd?: string } = {}) => {
    const release = join(tmp(), `release-${n++}`);
    const run = startCli(["run", ...args], {
      cwd: extra.cwd ?? root,
      home,
      env: { PATH: fake.path, FAKE_CLAUDE_RELEASE: release, ...extra.env },
    });
    return { ...run, release: () => writeFileSync(release, "") };
  };
  const go = (args: string[]) => cli(["run", ...args], { cwd: root, home, env: { PATH: fake.path } });
  const ps = () => cli(["ps"], { cwd: root, home });
  return { root, home, fake, start, go, ps };
}

type Started = ReturnType<ReturnType<typeof setup>["start"]>;

async function releaseAll(runs: Started[]): Promise<number[]> {
  for (const r of runs) r.release();
  return Promise.all(runs.map(async (r) => (await r.done).code));
}

describe("max_concurrent", () => {
  it("BR-24: with max_concurrent 3 the fourth run waits and starts when one ends; its stderr opens with the waiting line", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 3));
    const runs = [s.start(["-p", "sub", "x"]), s.start(["-p", "sub", "x"]), s.start(["-p", "sub", "x"])];
    let fourth: Started | undefined;
    try {
      await waitFor(() => s.fake.alive() === 3, "three workers to start");
      fourth = s.start(["-p", "sub", "x"]);
      await Bun.sleep(300);
      expect(s.fake.count()).toBe(3);
      expect(s.fake.alive()).toBe(3);
      runs[0]!.release();
      await waitFor(() => s.fake.count() === 4, "the fourth worker to start");
      fourth.release();
      const d = await fourth.done;
      expect(d.code).toBe(0);
      const first = d.stderr.split("\n")[0]!;
      expect(first.startsWith("delegate: waiting: profile=sub max_concurrent=3 running=")).toBe(true);
      expect(d.stderr.indexOf("session=")).toBeGreaterThan(d.stderr.indexOf("waiting"));
    } finally {
      expect(await releaseAll([...runs, ...(fourth === undefined ? [] : [fourth])])).toEqual([0, 0, 0, 0]);
    }
  }, 20_000);

  it("BR-24: four started at once never run more than three workers and all four finish", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 3));
    const runs = [s.start(["-p", "sub", "x"]), s.start(["-p", "sub", "x"]), s.start(["-p", "sub", "x"]), s.start(["-p", "sub", "x"])];
    try {
      await waitFor(() => s.fake.alive() >= 3, "three workers to start");
      let max = 0;
      const end = Date.now() + 700;
      while (Date.now() < end) {
        max = Math.max(max, s.fake.alive());
        await Bun.sleep(10);
      }
      expect(max).toBeLessThanOrEqual(3);
      expect(await releaseAll(runs)).toEqual([0, 0, 0, 0]);
    } finally {
      await releaseAll(runs);
    }
  }, 20_000);

  it("BR-24: a worker that exits 7 frees its slot for the waiting run", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const first = s.start(["-p", "sub", "x"], { env: { FAKE_CLAUDE_EXIT: "7" } });
    let second: Started | undefined;
    try {
      await waitFor(() => s.fake.alive() === 1, "the first worker to start");
      second = s.start(["-p", "sub", "x"]);
      await Bun.sleep(200);
      expect(s.fake.count()).toBe(1);
      first.release();
      expect((await first.done).code).toBe(7);
      await waitFor(() => s.fake.count() === 2, "the waiting worker to start");
      second!.release();
      expect((await second!.done).code).toBe(0);
    } finally {
      await releaseAll([first, ...(second === undefined ? [] : [second])]);
    }
  }, 20_000);

  it("BR-24: waiting runs take their turn in arrival order; delegate ps lists them in that order", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const running = s.start(["-p", "sub", "x"]);
    let a: Started | undefined;
    let b: Started | undefined;
    try {
      await waitFor(() => s.fake.alive() === 1, "the occupying worker to start");
      a = s.start(["-p", "sub", "-n", "a1", "x"]);
      await waitFor(() => s.ps().stdout.includes("\ta1\t"), "a to queue");
      b = s.start(["-p", "sub", "-n", "b1", "x"]);
      await waitFor(() => s.ps().stdout.includes("\tb1\t"), "b to queue");
      const queued = s.ps().stdout.split("\n").filter((l) => l !== "");
      expect(queued[0]!.startsWith("running\tsub\t-")).toBe(true);
      expect(queued[1]!.startsWith("waiting\tsub\ta1")).toBe(true);
      expect(queued[2]!.startsWith("waiting\tsub\tb1")).toBe(true);

      running.release();
      await waitFor(() => s.fake.count() === 2, "a to start");
      expect(s.ps().stdout).toContain("running\tsub\ta1");
      expect(s.fake.alive()).toBe(1);
      a.release();
      await waitFor(() => s.fake.count() === 3, "b to start");
      b.release();
      expect((await a.done).code).toBe(0);
      expect((await b.done).code).toBe(0);
    } finally {
      await releaseAll([running, ...(a === undefined ? [] : [a]), ...(b === undefined ? [] : [b])]);
    }
  }, 20_000);

  it("BR-24: a run arriving as a slot frees does not jump ahead of the one already waiting", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const running = s.start(["-p", "sub", "x"]);
    let a: Started | undefined;
    let late: Started | undefined;
    try {
      await waitFor(() => s.fake.alive() === 1, "the occupying worker to start");
      a = s.start(["-p", "sub", "-n", "a1", "x"]);
      await waitFor(() => s.ps().stdout.includes("\ta1\t"), "a to queue");
      running.release();
      late = s.start(["-p", "sub", "-n", "late1", "x"]);
      await waitFor(() => s.fake.count() === 2, "a to start");
      await waitFor(() => s.ps().stdout.includes("\tlate1\t"), "the late run to queue");
      const out = s.ps().stdout;
      expect(out).toContain("running\tsub\ta1");
      expect(out).toContain("waiting\tsub\tlate1");
      expect(s.fake.alive()).toBe(1);
      a.release();
      await waitFor(() => s.fake.count() === 3, "the late run to start");
      late.release();
      expect((await a.done).code).toBe(0);
      expect((await late.done).code).toBe(0);
    } finally {
      await releaseAll([running, ...(a === undefined ? [] : [a]), ...(late === undefined ? [] : [late])]);
    }
  }, 20_000);

  it("BR-24: SIGTERM to a waiting run exits 143, starts no worker and leaves the queue", async () => {
    const s = setup((c) => (c["profiles"]["sub"].max_concurrent = 1));
    const running = s.start(["-p", "sub", "x"]);
    try {
      await waitFor(() => s.fake.alive() === 1, "the occupying worker to start");
      const waiting = s.start(["-p", "sub", "-n", "w1", "x"]);
      await waitFor(() => s.ps().stdout.includes("\tw1\t"), "the waiting run to queue");
      waiting.proc.kill("SIGTERM");
      expect((await waiting.done).code).toBe(143);
      expect(s.fake.count()).toBe(1);
      expect(s.ps().stdout).not.toContain("waiting");
    } finally {
      await releaseAll([running]);
    }
  }, 20_000);

  it("BR-24: SIGKILL to the first waiter lets the second take the freed slot", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const running = s.start(["-p", "sub", "x"]);
    let a: Started | undefined;
    let b: Started | undefined;
    try {
      await waitFor(() => s.fake.alive() === 1, "the occupying worker to start");
      a = s.start(["-p", "sub", "-n", "a1", "x"]);
      await waitFor(() => s.ps().stdout.includes("\ta1\t"), "a to queue");
      b = s.start(["-p", "sub", "-n", "b1", "x"]);
      await waitFor(() => s.ps().stdout.includes("\tb1\t"), "b to queue");
      killQuietly(a.proc.pid);
      await a.proc.exited;
      running.release();
      await waitFor(() => s.fake.count() === 2, "b to start");
      expect(s.ps().stdout).toContain("running\tsub\tb1");
      b.release();
      expect((await b.done).code).toBe(0);
    } finally {
      await releaseAll([running, ...(a === undefined ? [] : [a]), ...(b === undefined ? [] : [b])]);
    }
  }, 20_000);

  it("BR-24: a SIGKILLed delegate whose worker still runs keeps the slot until that worker ends", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const first = s.start(["-p", "sub", "x"]);
    let second: Started | undefined;
    try {
      await waitFor(() => /worker=\d+/.test(s.ps().stdout) && s.fake.count() >= 1, "the worker to start");
      killQuietly(first.proc.pid);
      await first.proc.exited;
      second = s.start(["-p", "sub", "x"]);
      await Bun.sleep(300);
      expect(s.fake.count()).toBe(1);
      expect(s.ps().stdout).toContain("waiting");
      first.release();
      await waitFor(() => s.fake.count() === 2, "the second run to start after the orphan worker ends");
      second.release();
      expect((await second.done).code).toBe(0);
    } finally {
      await releaseAll([first, ...(second === undefined ? [] : [second])]);
    }
  }, 20_000);

  it("BR-24: a SIGKILLed delegate whose worker also ended does not make the next run wait", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const first = s.start(["-p", "sub", "x"]);
    try {
      await waitFor(() => /worker=\d+/.test(s.ps().stdout) && s.fake.count() >= 1, "the worker to start");
      killQuietly(first.proc.pid);
      await first.proc.exited;
      first.release();
      await waitFor(() => s.ps().stdout === "", "the orphan worker's record to be released");
      const r = s.go(["-p", "sub", "x"]);
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain("waiting");
    } finally {
      await releaseAll([first]);
    }
  }, 20_000);

  it("BR-24: claude failing to start after the slot is taken exits 4, frees the slot and removes the settings file", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const badBin = tmp("badbin-");
    writeFileSync(join(badBin, "claude"), "#!/nonexistent/interp\n", { mode: 0o755 });
    chmodSync(join(badBin, "claude"), 0o755);
    const freshTmp = tmp("tmpdir-");
    const r = cli(["run", "-p", "sub", "x"], { cwd: s.root, home: s.home, env: { PATH: `${badBin}:/usr/bin:/bin`, TMPDIR: freshTmp } });
    expect(r.code).toBe(4);
    expect(r.stderr).toContain("claude");
    expect(readdirSync(freshTmp)).toEqual([]);

    const next = s.start(["-p", "sub", "x"]);
    try {
      await waitFor(() => s.fake.alive() === 1, "the next run to start without waiting");
      next.release();
      const d = await next.done;
      expect(d.code).toBe(0);
      expect(d.stderr).not.toContain("waiting");
    } finally {
      await releaseAll([next]);
    }
  }, 20_000);

  it("BR-24: --resume also takes a slot and waits when the profile is full", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const running = s.start(["-p", "sub", "x"]);
    let resumed: Started | undefined;
    try {
      await waitFor(() => s.fake.alive() === 1, "the occupying worker to start");
      resumed = s.start(["-p", "sub", "--resume", "abc", "x"]);
      await Bun.sleep(250);
      expect(s.fake.count()).toBe(1);
      expect(s.ps().stdout).toContain("waiting\tsub\t-\tsession=abc");
      running.release();
      await waitFor(() => s.fake.count() === 2, "the resumed run to start");
      resumed.release();
      expect((await resumed.done).code).toBe(0);
    } finally {
      await releaseAll([running, ...(resumed === undefined ? [] : [resumed])]);
    }
  }, 20_000);

  it("BR-24: the main checkout and its linked worktree share the slots", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const wt = join(tmp(), "wt");
    sh(s.root, ["git", "worktree", "add", "-q", "-b", "side", wt], s.home);
    const main = s.start(["-p", "sub", "x"]);
    let fromWt: Started | undefined;
    try {
      await waitFor(() => s.fake.alive() === 1, "the main checkout's worker to start");
      fromWt = s.start(["-p", "sub", "x"], { cwd: wt });
      await Bun.sleep(250);
      expect(s.fake.count()).toBe(1);
      expect(s.ps().stdout).toContain("waiting");
      main.release();
      await waitFor(() => s.fake.count() === 2, "the worktree run to start");
      fromWt.release();
      expect((await main.done).code).toBe(0);
      expect((await fromWt.done).code).toBe(0);
    } finally {
      await releaseAll([main, ...(fromWt === undefined ? [] : [fromWt])]);
    }
  }, 20_000);

  it("BR-24: a project outside git keeps its own slots", async () => {
    const dir = tmp("plain-");
    const home = tmp("plainhome-");
    const c = structuredClone(goodConfig) as Cfg;
    c["profiles"].sub = { subscription: true, description: "hard design work", max_concurrent: 1 };
    writeJson(join(dir, CONFIG_REL), c);
    const fake = fakeClaude();
    let n = 0;
    const start = () => {
      const release = join(tmp(), `release-${n++}`);
      const run = startCli(["run", "-p", "sub", "x"], { cwd: dir, home, env: { PATH: fake.path, FAKE_CLAUDE_RELEASE: release } });
      return { ...run, release: () => writeFileSync(release, "") };
    };
    const first = start();
    let second: Started | undefined;
    try {
      await waitFor(() => fake.alive() === 1, "the first worker to start");
      second = start();
      await Bun.sleep(250);
      expect(fake.count()).toBe(1);
      first.release();
      await waitFor(() => fake.count() === 2, "the second run to start");
      second.release();
      expect((await first.done).code).toBe(0);
      expect((await second.done).code).toBe(0);
    } finally {
      await releaseAll([first, ...(second === undefined ? [] : [second])]);
    }
  }, 20_000);

  it("BR-24: the same profile name in another project has its own slots", async () => {
    const home = tmp("sharedhome-");
    const fake = fakeClaude();
    const project = (name: string, max: number) => {
      const dir = tmp(`${name}-`);
      const c = structuredClone(goodConfig) as Cfg;
      c["profiles"].sub = { subscription: true, description: "hard design work", max_concurrent: max };
      writeJson(join(dir, CONFIG_REL), c);
      return dir;
    };
    const other = project("other", 3);
    const mine = project("mine", 1);
    let n = 0;
    const start = (dir: string, releaseNote = "") => {
      const release = join(tmp(), `release-${n++}`);
      const run = startCli(["run", "-p", "sub", "x"], { cwd: dir, home, env: { PATH: fake.path, FAKE_CLAUDE_RELEASE: release } });
      return { ...run, release: () => writeFileSync(release, releaseNote) };
    };
    const others = [start(other), start(other), start(other)];
    let mineRun: Started | undefined;
    try {
      await waitFor(() => fake.alive() === 3, "the other project's three workers");
      mineRun = start(mine);
      await waitFor(() => fake.count() === 4, "this project's run to start at once");
      mineRun.release();
      expect((await mineRun.done).stderr).not.toContain("waiting");
    } finally {
      await releaseAll([...others, ...(mineRun === undefined ? [] : [mineRun])]);
    }
  }, 20_000);

  it("BR-24: a run uses the n it read; raising or lowering the config later changes only later runs", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 3));
    const runs = [s.start(["-p", "sub", "x"]), s.start(["-p", "sub", "x"]), s.start(["-p", "sub", "x"])];
    let fourth: Started | undefined;
    try {
      await waitFor(() => s.fake.alive() === 3, "three workers to start");
      const lower = structuredClone(goodConfig) as Cfg;
      lower["profiles"].sub = { subscription: true, description: "hard design work", max_concurrent: 1 };
      writeJson(join(s.root, CONFIG_REL), lower);
      fourth = s.start(["-p", "sub", "x"]);
      await Bun.sleep(250);
      expect(s.fake.alive()).toBe(3);
      runs[0]!.release();
      await waitFor(() => s.fake.alive() === 2, "one worker to end");
      runs[1]!.release();
      await waitFor(() => s.fake.alive() === 1, "another worker to end");
      await Bun.sleep(250);
      expect(s.fake.count()).toBe(3);
      runs[2]!.release();
      await waitFor(() => s.fake.count() === 4, "the fourth run to start once slots are below 1");
      fourth.release();
      expect((await fourth.done).code).toBe(0);
    } finally {
      await releaseAll([...runs, ...(fourth === undefined ? [] : [fourth])]);
    }
  }, 20_000);

  it("BR-24: a profile without max_concurrent never waits, even beside a full one and with five of its own", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const busy = s.start(["-p", "sub", "x"]);
    let cheap: Started[] = [];
    try {
      await waitFor(() => s.fake.alive() === 1, "the sub worker to start");
      cheap = [s.start(["-p", "cheap", "x"]), s.start(["-p", "cheap", "x"]), s.start(["-p", "cheap", "x"]), s.start(["-p", "cheap", "x"]), s.start(["-p", "cheap", "x"])];
      await waitFor(() => s.fake.alive() === 6, "all five cheap workers to run at once");
      expect(await releaseAll(cheap)).toEqual([0, 0, 0, 0, 0]);
      for (const r of cheap) expect((await r.done).stderr).not.toContain("waiting");
    } finally {
      await releaseAll([busy, ...cheap]);
    }
  }, 20_000);

  it("BR-24, BR-1: an unwritable records directory exits 4 (an environment error) naming it, and no worker starts", () => {
    const { root, home } = repo();
    configure(root, home);
    const runs = join(home, ".claude", "delegate", "runs");
    mkdirSync(runs, { recursive: true });
    chmodSync(runs, 0o500);
    try {
      const fake = fakeClaude();
      const r = cli(["run", "-p", "cheap", "x"], { cwd: root, home, env: { PATH: fake.path } });
      expect(r.code).toBe(4);
      expect(r.stderr).toContain("runs");
      expect(fake.called()).toBe(false);
    } finally {
      chmodSync(runs, 0o700);
    }
  });

  it("BR-24: an unusable records directory exits 4 naming it, and no worker starts", () => {
    const { root, home } = repo();
    configure(root, home);
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "delegate"), "not a directory");
    const fake = fakeClaude();
    const r = cli(["run", "-p", "cheap", "x"], { cwd: root, home, env: { PATH: fake.path } });
    expect(r.code).toBe(4);
    expect(r.stderr).toContain("runs");
    expect(fake.called()).toBe(false);
  });

  it("BR-24: a record write failing after the worker started stops and waits for it, then exits 4 and frees the slot", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const freshTmp = tmp("tmpdir-");
    const run = startCli(["run", "-p", "sub", "x"], {
      cwd: s.root,
      home: s.home,
      // reason: the post-spawn write failure is otherwise only reachable through a real I/O failure
      env: { PATH: s.fake.path, FAKE_CLAUDE_RELEASE: join(tmp(), "never"), TMPDIR: freshTmp, DELEGATE_TEST_FAIL_RECORD_WRITE_AFTER_SPAWN: "1" },
    });
    const d = await run.done;
    expect(d.code).toBe(4);
    expect(d.stderr).toContain("runs");
    // reason: a leaked worker would boot and wait for its release file; the delegate must have stopped it before exiting
    await Bun.sleep(400);
    expect(s.fake.alive()).toBe(0);
    expect(s.ps().stdout).toBe("");
    expect(readdirSync(freshTmp)).toEqual([]);

    const next = s.start(["-p", "sub", "x"]);
    try {
      await waitFor(() => s.fake.alive() === 1, "the next run to start without waiting");
      next.release();
      const n = await next.done;
      expect(n.code).toBe(0);
      expect(n.stderr).not.toContain("waiting");
    } finally {
      await releaseAll([next]);
    }
  }, 20_000);

  it("BR-24: a lock file left by a killed run does not delay the next run", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const dir = projectRecordsDir(s.root, { HOME: s.home });
    mkdirSync(dir, { recursive: true });
    // reason: a delegation killed while holding the lock leaves this file; the kernel lock must not need a takeover delay.
    writeFileSync(join(dir, ".lock"), "");
    const run = s.start(["-p", "sub", "x"]);
    try {
      await waitFor(() => s.fake.alive() === 1, "the worker to start at once", 1500);
      run.release();
      expect((await run.done).code).toBe(0);
    } finally {
      await releaseAll([run]);
    }
  }, 20_000);

  it("BR-24: four runs racing past a dead run's record and lock never hold more than one slot", async () => {
    const s = setup((c) => (c["profiles"].sub.max_concurrent = 1));
    const dead = Bun.spawn(["sleep", "60"], { stdout: "ignore", stderr: "ignore" });
    const deadPid = dead.pid;
    killQuietly(deadPid);
    await dead.exited;
    const dir = projectRecordsDir(s.root, { HOME: s.home });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".lock"), "");
    writeFileSync(
      join(dir, `${deadPid}-left.json`),
      JSON.stringify({
        id: `${deadPid}-left`,
        profile: "sub",
        name: null,
        session: "left-over",
        pid: deadPid,
        pidStart: null,
        workerPid: null,
        workerPidStart: null,
        state: "running",
        since: "2026-11-22T00:00:00Z",
        seq: 1,
        why: null,
      }),
    );
    const runs = [s.start(["-p", "sub", "x"]), s.start(["-p", "sub", "x"]), s.start(["-p", "sub", "x"]), s.start(["-p", "sub", "x"])];
    try {
      await waitFor(() => s.fake.alive() === 1, "one worker to start");
      let max = 0;
      const end = Date.now() + 800;
      while (Date.now() < end) {
        max = Math.max(max, s.fake.alive());
        await Bun.sleep(10);
      }
      expect(max).toBe(1);
      expect(await releaseAll(runs)).toEqual([0, 0, 0, 0]);
    } finally {
      await releaseAll(runs);
    }
  }, 20_000);
});
