import { describe, expect, it } from "bun:test";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_REL, cli, configure, fakeClaude, goodConfig, repo, startCli, tmp, waitFor, writeJson } from "../kernel/testkit.ts";

type Cfg = Record<string, any>;

const BRIEF_REL = ".claude/lanes/design.md";

/** A transcript line like Claude Code's: one assistant message with usage and model. */
const asst = (tokens: { input: number; read?: number; created?: number } | null, model = "m1", text = "done") =>
  JSON.stringify({
    type: "assistant",
    message: {
      model,
      content: [{ type: "text", text }],
      ...(tokens === null ? {} : { usage: { input_tokens: tokens.input, cache_read_input_tokens: tokens.read ?? 0, cache_creation_input_tokens: tokens.created ?? 0, output_tokens: 10 } }),
    },
  }) + "\n";

const result = (window: unknown = 1_000_000, text = "ok") => JSON.stringify({ result: text, modelUsage: { m1: { contextWindow: window } } });

function setup(mutate?: (c: Cfg) => void, brief = "Never edit active rules.") {
  const { root, home } = repo();
  const c = structuredClone(goodConfig) as Cfg;
  c["profiles"].sub = { subscription: true, model: "opus" };
  c["lanes"] = { design: { profile: "sub", brief: BRIEF_REL } };
  mutate?.(c);
  configure(root, home, c);
  mkdirSync(join(root, ".claude", "lanes"), { recursive: true });
  writeFileSync(join(root, BRIEF_REL), brief);
  const fake = fakeClaude();
  const transcripts = join(home, ".claude", "projects", "any");
  /** A finished run: by default 300000 input tokens of a 1000000 window. */
  const go = (args: string[], env: Record<string, string> = {}) =>
    cli(["run", ...args], {
      cwd: root,
      home,
      env: { PATH: fake.path, FAKE_CLAUDE_TRANSCRIPT_DIR: transcripts, FAKE_CLAUDE_TRANSCRIPT: asst({ input: 1000, read: 299000 }), FAKE_CLAUDE_STDOUT: result(), ...env },
    });
  const start = (args: string[], release: string, env: Record<string, string> = {}) =>
    startCli(["run", ...args], { cwd: root, home, env: { PATH: fake.path, FAKE_CLAUDE_RELEASE: release, FAKE_CLAUDE_STDOUT: result(), ...env } });
  return { root, home, fake, go, start, config: c };
}

const sessionOf = (argv: string[]) => {
  const i = argv.indexOf("--session-id");
  return i >= 0 ? argv[i + 1]! : argv[argv.indexOf("--resume") + 1]!;
};
const resumed = (argv: string[]) => (argv.includes("--resume") ? argv[argv.indexOf("--resume") + 1] : undefined);
const prompt = (argv: string[]) => argv[argv.indexOf("--append-system-prompt") + 1]!;

describe("choosing the lane's session", () => {
  it("BR-27: a lane never used starts a new session on the lane's profile and says so", () => {
    const s = setup();
    const r = s.go(["--lane", "design", "x"]);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("delegate: lane=design new session: no earlier run");
    expect(r.stderr).toContain("profile=sub");
    expect(s.fake.read().argv).toContain("--session-id");
  });

  it("BR-27: after a clean run below the threshold the next one resumes that session; the lane line follows the profile line", () => {
    const s = setup();
    expect(s.go(["--lane", "design", "x"]).code).toBe(0);
    const first = sessionOf(s.fake.read().argv);
    const r = s.go(["--lane", "design", "y"]);
    expect(r.code).toBe(0);
    expect(resumed(s.fake.read().argv)).toBe(first);
    expect(s.fake.read().argv).not.toContain("--session-id");
    const lines = r.stderr.split("\n");
    const at = lines.findIndex((l) => l.startsWith("delegate: profile="));
    expect(lines[at + 1]).toBe("delegate: lane=design resumed (context 300000/1000000 < 0.5)");
  });

  const ratioCases: [number, number | undefined, string][] = [
    [500000, undefined, "new session: context 500000/1000000 >= 0.5"],
    [499999, undefined, "resumed (context 499999/1000000 < 0.5)"],
    [500000, 0.6, "resumed (context 500000/1000000 < 0.6)"],
  ];
  for (const [tokens, below, expected] of ratioCases) {
    it(`BR-27: the raw ratio is compared: ${tokens} tokens with resume_below ${below ?? "unset"} → ${expected.split(" ")[0]}`, () => {
      const s = setup((c) => {
        if (below !== undefined) c["lanes"].design.resume_below = below;
      });
      s.go(["--lane", "design", "x"], { FAKE_CLAUDE_TRANSCRIPT: asst({ input: tokens }) });
      expect(s.go(["--lane", "design", "y"]).stderr).toContain(expected);
    });
  }

  it("BR-27: resume_below 0 never resumes", () => {
    const s = setup((c) => (c["lanes"].design.resume_below = 0));
    s.go(["--lane", "design", "x"]);
    const r = s.go(["--lane", "design", "y"]);
    expect(r.stderr).toContain("new session: lane never resumes (resume_below 0)");
    expect(s.fake.read().argv).toContain("--session-id");
  });

  it("BR-27: a failed earlier run is not resumed", () => {
    const s = setup();
    s.go(["--lane", "design", "x"], { FAKE_CLAUDE_EXIT: "1" });
    expect(s.go(["--lane", "design", "y"]).stderr).toContain("new session: earlier run exited 1");
  });

  it("BR-27: a signalled earlier run is not resumed", () => {
    const t = setup();
    expect(t.go(["--lane", "design", "x"], { FAKE_CLAUDE_SIGNAL: "SIGTERM" }).code).toBe(143);
    expect(t.go(["--lane", "design", "y"]).stderr).toContain("new session: earlier run exited 143");
  });

  it("BR-27: an earlier run whose delegate was SIGKILLed is not resumed", async () => {
    const u = setup();
    const release = join(tmp(), "release");
    const run = u.start(["--lane", "design", "x"], release);
    await waitFor(() => u.fake.alive() === 1, "the worker to start");
    run.proc.kill("SIGKILL");
    // reason: the orphaned worker still holds the killed delegate's stderr, so release it before reading.
    writeFileSync(release, "");
    await run.done;
    await waitFor(() => u.fake.alive() === 0, "the orphaned worker to end");
    expect(u.go(["--lane", "design", "y"]).stderr).toContain("new session: earlier run has no exit code");
  });

  it("BR-27: another profile starts new", () => {
    const s = setup();
    s.go(["--lane", "design", "x"]);
    const r = s.go(["--lane", "design", "-p", "cheap", "y"]);
    expect(r.stderr).toContain("new session: earlier run used profile sub");
    expect(r.stderr).toContain("profile=cheap");
  });

  it("BR-27: the same profile with another model starts new; a description change still resumes", () => {
    const t = setup();
    t.go(["--lane", "design", "x"]);
    t.config["profiles"].sub.model = "sonnet";
    writeJson(join(t.root, CONFIG_REL), t.config);
    expect(t.go(["--lane", "design", "y"]).stderr).toContain("new session: profile sub changed since the earlier run");

    const u = setup();
    u.go(["--lane", "design", "x"]);
    u.config["profiles"].sub.description = "anything";
    writeJson(join(u.root, CONFIG_REL), u.config);
    expect(u.go(["--lane", "design", "y"]).stderr).toContain("lane=design resumed");
  });

  it("BR-27: another working directory or -w starts new; the same directory through a symlink resumes", () => {
    const s = setup();
    const a = join(s.root, "wt-a");
    const b = join(s.root, "wt-b");
    mkdirSync(a);
    mkdirSync(b);
    s.go(["--lane", "design", "-C", a, "x"]);
    const r = s.go(["--lane", "design", "-C", b, "y"]);
    expect(r.stderr).toContain(`new session: earlier run worked in ${a}`);
    s.go(["--lane", "design", "-C", a, "z"]);
    const link = join(tmp(), "link");
    symlinkSync(a, link);
    expect(s.go(["--lane", "design", "-C", link, "w"]).stderr).toContain("lane=design resumed");

    const t = setup();
    t.go(["--lane", "design", "-w", "a", "x"]);
    expect(t.go(["--lane", "design", "y"]).stderr).toContain("new session: earlier run used worktree a");
  });

  it("BR-27: a session resumed outside the lane after the lane's run is not resumed again", () => {
    const s = setup();
    s.go(["--lane", "design", "x"]);
    const id = sessionOf(s.fake.read().argv);
    expect(s.go(["-p", "sub", "--resume", id, "manual"]).code).toBe(0);
    expect(s.go(["--lane", "design", "y"]).stderr).toContain(`new session: session ${id} was resumed after the earlier run`);
  });

  it("BR-27: a session still running elsewhere is not resumed and is not a conflict", async () => {
    const s = setup();
    s.go(["--lane", "design", "x"]);
    const id = sessionOf(s.fake.read().argv);
    const release = join(tmp(), "release");
    const other = s.start(["-p", "sub", "--resume", id, "manual"], release);
    try {
      await waitFor(() => s.fake.alive() === 1, "the manual resume to start");
      const r = s.go(["--lane", "design", "y"]);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(`new session: session ${id} is still running`);
    } finally {
      writeFileSync(release, "");
      await other.done;
    }
  });

  it("BR-27: two lane runs at once that could both resume: one resumes, the other starts new, neither exits 5", async () => {
    const s = setup();
    s.go(["--lane", "design", "x"]);
    const id = sessionOf(s.fake.read().argv);
    const release = join(tmp(), "release");
    const a = s.start(["--lane", "design", "a"], release);
    const b = s.start(["--lane", "design", "b"], release);
    await waitFor(() => s.fake.alive() === 2, "both workers to start");
    writeFileSync(release, "");
    const [ra, rb] = await Promise.all([a.done, b.done]);
    expect(ra.code).toBe(0);
    expect(rb.code).toBe(0);
    const later = s.fake.runs().filter((w) => w.argv.includes("a") || w.argv.includes("b"));
    expect(later.filter((w) => resumed(w.argv) === id).length).toBe(1);
    expect(later.filter((w) => w.argv.includes("--session-id")).length).toBe(1);
    expect([ra.stderr, rb.stderr].some((e) => e.includes("new session: earlier run has no exit code"))).toBe(true);
  });

  it("BR-27: runs that end out of order: the latest started stays the lane's earlier run", async () => {
    const s = setup();
    const releaseA = join(tmp(), "a");
    const a = s.start(["--lane", "design", "-n", "wa", "a"], releaseA);
    await waitFor(() => s.fake.alive() === 1, "A to start");
    const b = s.go(["--lane", "design", "--new", "-n", "wb", "b"]);
    expect(b.code).toBe(0);
    const bSession = sessionOf(s.fake.runs().find((w) => w.argv.includes("wb"))!.argv);
    writeFileSync(releaseA, "");
    expect((await a.done).code).toBe(0);
    // A ended last, but B is the lane's earlier run, and B can be resumed.
    const r = s.go(["--lane", "design", "c"]);
    expect(r.stderr).toContain("lane=design resumed");
    expect(resumed(s.fake.runs().find((w) => w.argv.includes("c"))!.argv)).toBe(bSession);
  });

  it("BR-27: a run still queued or running is the lane's earlier run, so the next starts new", async () => {
    const s = setup();
    const release = join(tmp(), "release");
    const a = s.start(["--lane", "design", "a"], release);
    try {
      await waitFor(() => s.fake.alive() === 1, "A to start");
      expect(s.go(["--lane", "design", "c"]).stderr).toContain("new session: earlier run has no exit code");
    } finally {
      writeFileSync(release, "");
      await a.done;
    }
  });

  const unknownCases: [string, () => Record<string, string>, string][] = [
    ["no transcript", () => ({ FAKE_CLAUDE_TRANSCRIPT_DIR: join(tmp(), "nowhere-else") }), "context unknown: no transcript found"],
    ["last message without usage", () => ({ FAKE_CLAUDE_TRANSCRIPT: asst({ input: 10 }) + asst(null) }), "context unknown: the last assistant message has no usable usage"],
    ["window 0", () => ({ FAKE_CLAUDE_STDOUT: result(0) }), "context unknown: the worker's result has no positive contextWindow for m1"],
    ["stdout not JSON", () => ({ FAKE_CLAUDE_STDOUT: "not json" }), "context unknown: the worker's stdout is not JSON"],
    ["a transcript line not JSON", () => ({ FAKE_CLAUDE_TRANSCRIPT: "{oops\n" + asst({ input: 10 }) }), "context unknown: line 1 of the transcript is not JSON"],
  ];
  for (const [what, env, expected] of unknownCases) {
    it(`BR-27: an unknown context (${what}) starts new; the earlier run's exit code was still the worker's`, () => {
      const s = setup();
      expect(s.go(["--lane", "design", "x"], env()).code).toBe(0);
      expect(s.go(["--lane", "design", "y"]).stderr).toContain(`new session: ${expected}`);
    });
  }

  it("BR-27: --new starts new; --resume is used as given and still conflicts with a running session", async () => {
    const s = setup();
    s.go(["--lane", "design", "x"]);
    expect(s.go(["--lane", "design", "--new", "y"]).stderr).toContain("lane=design new session: --new");
    const r = s.go(["--lane", "design", "--resume", "abc", "z"]);
    expect(r.stderr).toContain("lane=design resumed by --resume");
    expect(resumed(s.fake.read().argv)).toBe("abc");
    const release = join(tmp(), "release");
    const held = s.start(["-p", "cheap", "--resume", "held", "x"], release);
    try {
      await waitFor(() => s.fake.alive() === 1, "the held session to start");
      expect(s.go(["--lane", "design", "--resume", "held", "y"]).code).toBe(5);
    } finally {
      writeFileSync(release, "");
      await held.done;
    }
  });

  it("BR-27, BR-2: --new without --lane or with --resume is a usage error; an unknown lane is exit 3 listing the lanes", () => {
    const s = setup();
    expect(s.go(["--new", "x"]).code).toBe(2);
    expect(s.go(["--lane", "design", "--new", "--resume", "abc", "x"]).code).toBe(2);
    const r = s.go(["--lane", "nope", "x"]);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain("design");
    expect(s.fake.called()).toBe(false);
  });

  it("BR-27: a profile that needs a reason still needs --why on a lane; a full quota still queues and keeps the chosen session", async () => {
    const s = setup((c) => {
      c["profiles"].sub.requires_reason = true;
      c["profiles"].sub.description = "hard design";
      c["profiles"].sub.max_concurrent = 1;
    });
    expect(s.go(["--lane", "design", "x"]).code).toBe(2);
    expect(s.go(["--lane", "design", "--why", "hard design", "x"]).code).toBe(0);
    const id = sessionOf(s.fake.read().argv);
    const release = join(tmp(), "busy");
    const busy = s.start(["-p", "sub", "--why", "hard design", "busy"], release);
    let queued: ReturnType<typeof s.start> | undefined;
    try {
      await waitFor(() => s.fake.alive() === 1, "the busy worker to start");
      queued = s.start(["--lane", "design", "--why", "hard design", "-n", "q", "y"], join(tmp(), "never"), {
        FAKE_CLAUDE_RELEASE: "",
      });
      await waitFor(() => cli(["ps"], { cwd: s.root, home: s.home }).stdout.includes("waiting\tsub\tq"), "the lane run to queue");
      const line = cli(["ps"], { cwd: s.root, home: s.home }).stdout.split("\n").find((l) => l.includes("\tq\t"))!;
      expect(line).toContain(`session=${id}`);
      expect(line).toContain("\tlane=design\twhy=hard design");
    } finally {
      writeFileSync(release, "");
      await busy.done;
      if (queued) await queued.done;
    }
    expect(resumed(s.fake.runs().find((w) => w.argv.includes("y"))!.argv)).toBe(id);
  });

  it("BR-27: a run that never starts its worker leaves no lane record: the next run still resumes the one before", () => {
    const s = setup();
    s.go(["--lane", "design", "x"]);
    const id = sessionOf(s.fake.read().argv);
    expect(s.go(["--lane", "design", "-C", "/does-not-exist", "y"]).code).toBe(4);
    expect(s.go(["--lane", "design", "z"]).stderr).toContain("lane=design resumed");
    expect(resumed(s.fake.read().argv)).toBe(id);
  });

  it("BR-27: an unwritable records directory is exit 4 and no worker starts", () => {
    const s = setup();
    mkdirSync(join(s.home, ".claude"), { recursive: true });
    writeFileSync(join(s.home, ".claude", "delegate"), "a file where the records directory should be");
    const r = s.go(["--lane", "design", "x"]);
    expect(r.code).toBe(4);
    expect(s.fake.called()).toBe(false);
  });

  it("BR-27: a run without --lane writes no lane line and is no lane's earlier run", () => {
    const s = setup();
    const r = s.go(["-p", "sub", "x"]);
    expect(r.stderr).not.toContain("lane=");
    expect(s.go(["--lane", "design", "y"]).stderr).toContain("new session: no earlier run");
  });

  it("BR-8: a lane's profile is used without a default; --profile overrides it; no lane profile and no default is exit 3", () => {
    const s = setup((c) => delete c["default"]);
    expect(s.go(["--lane", "design", "x"]).stderr).toContain("profile=sub");
    expect(s.go(["--lane", "design", "-p", "cheap", "x"]).stderr).toContain("profile=cheap");
    const t = setup((c) => {
      delete c["default"];
      delete c["lanes"].design.profile;
    });
    expect(t.go(["--lane", "design", "x"]).code).toBe(3);
  });
});

describe("the lane's brief", () => {
  it("BR-28, BR-10: the one system prompt carries the lane, the brief path and content, the Lane lessons request and the failure rules", () => {
    const s = setup();
    s.go(["--lane", "design", "x"]);
    const argv = s.fake.read().argv;
    expect(argv.filter((a) => a === "--append-system-prompt").length).toBe(1);
    const p = prompt(argv);
    for (const part of ["design", BRIEF_REL, "Never edit active rules.", "Lane lessons", "twice in a row"]) expect(p).toContain(part);
  });

  it("BR-28: a resumed run carries the brief too, as the file is now", () => {
    const s = setup();
    s.go(["--lane", "design", "x"]);
    writeFileSync(join(s.root, BRIEF_REL), "Run check_lessons before landing.");
    const r = s.go(["--lane", "design", "y"]);
    expect(r.stderr).toContain("lane=design resumed");
    const p = prompt(s.fake.read().argv);
    expect(p).toContain("Run check_lessons before landing.");
    expect(p).not.toContain("Never edit active rules.");
  });

  it("BR-28: a missing, oversized or non-UTF-8 brief is exit 3 naming the lane and path; it comes before a missing --why; exactly 32768 bytes is fine", () => {
    const s = setup((c) => {
      c["profiles"].sub.requires_reason = true;
      c["profiles"].sub.description = "hard design";
    });
    rmSync(join(s.root, BRIEF_REL));
    const r = s.go(["--lane", "design", "x"]);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain("design");
    expect(r.stderr).toContain("design.md");
    writeFileSync(join(s.root, BRIEF_REL), "a".repeat(32769));
    expect(s.go(["--lane", "design", "--why", "hard design", "x"]).code).toBe(3);
    writeFileSync(join(s.root, BRIEF_REL), Buffer.from([0xff, 0xfe, 0x41]));
    expect(s.go(["--lane", "design", "--why", "hard design", "x"]).code).toBe(3);
    expect(s.fake.called()).toBe(false);
    writeFileSync(join(s.root, BRIEF_REL), "a".repeat(32768));
    expect(s.go(["--lane", "design", "--why", "hard design", "x"]).code).toBe(0);
  });

  it("BR-28, BR-4: another lane's broken brief does not stop a run on this lane or without a lane; check reports it", () => {
    const s = setup((c) => (c["lanes"].art = { brief: ".claude/lanes/missing.md" }));
    expect(s.go(["--lane", "design", "x"]).code).toBe(0);
    expect(s.go(["-p", "cheap", "x"]).code).toBe(0);
    const r = cli(["check"], { cwd: s.root, home: s.home });
    expect(r.code).toBe(3);
    expect(r.stderr).toContain(`lane "art"`);
    expect(r.stderr).toContain("brief");
  });

  const lessonCases: [string, boolean][] = [
    ["done\n## Lane lessons\n- rebase onto local main, not origin/main", true],
    ["done\n### Lane lessons\n- x", true],
    ["see the Lane lessons below", false],
    ["lane lessons\n- x", false],
    ["Lane lessons:\n- x", false],
  ];
  for (const [text, reminded] of lessonCases) {
    it(`BR-28: a report ${JSON.stringify(text.split("\n")[1] ?? text)} ${reminded ? "gets" : "does not get"} the Lane lessons reminder; the brief is unchanged`, async () => {
      const s = setup();
      const r = s.go(["--lane", "design", "x"], { FAKE_CLAUDE_STDOUT: result(1_000_000, text) });
      expect(r.code).toBe(0);
      if (reminded) expect(r.stderr).toContain(`delegate: lane=design reported lessons: fold them into ${BRIEF_REL}`);
      else expect(r.stderr).not.toContain("reported lessons");
      expect(await Bun.file(join(s.root, BRIEF_REL)).text()).toBe("Never edit active rules.");
    });
  }

  it("BR-28: without --lane there is no Lane lessons request", () => {
    const s = setup();
    s.go(["-p", "cheap", "x"]);
    expect(prompt(s.fake.read().argv)).not.toContain("Lane lessons");
  });
});

describe("lanes in the config, ps and the session-start note", () => {
  it("BR-4: check lists each lane after the profiles", () => {
    const s = setup((c) => (c["lanes"].design = { profile: "cheap", brief: BRIEF_REL, description: "rule text" }));
    const r = cli(["check"], { cwd: s.root, home: s.home });
    expect(r.code).toBe(0);
    const lines = r.stdout.trim().split("\n");
    expect(lines[lines.length - 1]).toBe(`lane design\tprofile=cheap\tresume_below=0.5\tbrief=${BRIEF_REL}\tdescription=rule text`);
  });

  const badLanes: [string, (c: Cfg) => void, string][] = [
    ["no brief", (c) => delete c["lanes"].design.brief, "brief"],
    ["unknown profile", (c) => (c["lanes"].design.profile = "nope"), "profile"],
    ["a name with a space", (c) => (c["lanes"]["my lane"] = { brief: BRIEF_REL }), "my lane"],
    ["resume_below -0.1", (c) => (c["lanes"].design.resume_below = -0.1), "resume_below"],
    ["resume_below 1.5", (c) => (c["lanes"].design.resume_below = 1.5), "resume_below"],
    ["resume_below as a string", (c) => (c["lanes"].design.resume_below = "0.5"), "resume_below"],
    ["lanes as an array", (c) => (c["lanes"] = []), "lanes"],
  ];
  for (const [what, mutate, field] of badLanes) {
    it(`BR-4: a lane with ${what} fails check, naming ${field}`, () => {
      const s = setup(mutate);
      const r = cli(["check"], { cwd: s.root, home: s.home });
      expect(r.code).toBe(3);
      expect(r.stderr).toContain(field);
    });
  }

  for (const v of [0, 1]) {
    it(`BR-4: resume_below ${v} is valid and listed`, () => {
      const s = setup((c) => (c["lanes"].design.resume_below = v));
      const r = cli(["check"], { cwd: s.root, home: s.home });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(`resume_below=${v}`);
    });
  }

  it("BR-4: a missing brief fails check, saying only that lane is refused, but not a run without --lane", () => {
    const s = setup();
    rmSync(join(s.root, BRIEF_REL));
    const r = cli(["check"], { cwd: s.root, home: s.home });
    expect(r.code).toBe(3);
    expect(r.stderr.split("\n")[0]).toStartWith("delegate: lane brief problems in");
    expect(r.stderr).not.toContain("invalid config");
    expect(r.stderr).toContain("every other dispatch still works");
    expect(s.go(["-p", "cheap", "x"]).code).toBe(0);
  });

  it("BR-25: ps shows lane= after since and before why; a run without a lane has none", async () => {
    const s = setup();
    const release = join(tmp(), "release");
    const a = s.start(["--lane", "design", "-n", "w1", "--why", "hard design: x", "a"], release);
    const b = s.start(["-p", "cheap", "-n", "w2", "b"], release);
    try {
      await waitFor(() => s.fake.alive() === 2, "both workers to start");
      const out = cli(["ps"], { cwd: s.root, home: s.home }).stdout;
      expect(out).toMatch(/\tw1\t.*\tsince=[^\t]+\tlane=design\twhy=hard design: x\n/);
      expect(out.split("\n").find((l) => l.includes("\tw2\t"))).not.toContain("lane=");
    } finally {
      writeFileSync(release, "");
      await Promise.all([a.done, b.done]);
    }
  });

  it("BR-13: the session-start note lists the lanes and how to use them; without lanes it says nothing about them", () => {
    const s = setup((c) => (c["lanes"].design.description = "rule text"));
    const r = cli(["hook", "session-start"], { cwd: s.root, home: s.home, stdin: "{}" });
    expect(r.stdout).toContain("- lane design (profile sub): rule text");
    expect(r.stdout).toContain("--lane");
    expect(r.stdout).toContain("Lane lessons");
    const t = setup((c) => delete c["lanes"]);
    expect(cli(["hook", "session-start"], { cwd: t.root, home: t.home, stdin: "{}" }).stdout).not.toContain("--lane");
  });
});
