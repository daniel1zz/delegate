import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_REL, MAIN, cli, configure, fakeClaude, goodConfig, killQuietly, repo, writeJson } from "../kernel/testkit.ts";
import { workerName } from "./worker.ts";

type Cfg = Record<string, any>;

/** A configured project plus a fake claude on PATH; `go` runs `delegate run ...` there. */
function setup(config: Cfg = goodConfig) {
  const { root, home } = repo();
  configure(root, home, config);
  const fake = fakeClaude();
  const go = (args: string[], extra: { env?: Record<string, string>; stdin?: string; cwd?: string } = {}) =>
    cli(["run", ...args], {
      cwd: extra.cwd ?? root,
      home,
      env: { PATH: fake.path, ...extra.env },
      ...(extra.stdin === undefined ? {} : { stdin: extra.stdin }),
    });
  return { root, home, fake, go };
}

const mutated = (f: (c: Cfg) => void): Cfg => {
  const c = structuredClone(goodConfig) as Cfg;
  f(c);
  return c;
};

/** The worker's arguments after --settings <file>, which differs per run. */
const argsAfterSettings = (argv: string[]) => argv.slice(argv.indexOf("--settings") + 2);

describe("nested delegation", () => {
  it("BR-7: inside a worker, delegate run refuses with exit 1 before reading any config", () => {
    const s = setup();
    const r = s.go(["do x"], { env: { CLAUDE_DELEGATE_CHILD: "1" } });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("worker");
    expect(s.fake.called()).toBe(false);

    const bare = repo();
    const noConfig = cli(["run", "do x"], { cwd: bare.root, home: bare.home, env: { CLAUDE_DELEGATE_CHILD: "1" } });
    expect(noConfig.code).toBe(1);
  });

  it("BR-7: check still works inside a worker, and an empty marker does not count", () => {
    const s = setup();
    expect(cli(["check"], { cwd: s.root, home: s.home, env: { CLAUDE_DELEGATE_CHILD: "1" } }).code).toBe(0);
    expect(s.go(["do x"], { env: { CLAUDE_DELEGATE_CHILD: "" } }).code).toBe(0);
    expect(s.fake.called()).toBe(true);
  });
});

describe("profile choice", () => {
  it("BR-8: --profile wins, otherwise the config's default", () => {
    const s = setup();
    s.go(["do x"]);
    expect(s.fake.read().env["CLAUDE_DELEGATE_PROFILE"]).toBe("cheap");
    s.go(["--profile", "strong", "do x"]);
    expect(s.fake.read().env["CLAUDE_DELEGATE_PROFILE"]).toBe("strong");
  });

  it("BR-8: no default and no --profile, or an unknown profile, exits 3 without starting a worker", () => {
    const noDefault = setup(mutated((c) => delete c["default"]));
    const a = noDefault.go(["do x"]);
    expect(a.code).toBe(3);
    expect(a.stderr).toContain("--profile");
    expect(a.stderr).toContain("default");

    const s = setup();
    const b = s.go(["--profile", "nope", "do x"]);
    expect(b.code).toBe(3);
    expect(b.stderr).toContain("cheap, strong");
    for (const inherited of ["constructor", "toString", "__proto__"]) {
      expect(s.go(["--profile", inherited, "do x"]).code).toBe(3);
    }
    expect(noDefault.fake.called() || s.fake.called()).toBe(false);
  });

  it("BR-8: a missing, unignored or partly invalid config stops the run before the worker", () => {
    const missing = repo();
    const fake = fakeClaude();
    expect(cli(["run", "x"], { cwd: missing.root, home: missing.home, env: { PATH: fake.path } }).code).toBe(3);

    const unignored = repo();
    writeJson(join(unignored.root, CONFIG_REL), goodConfig);
    expect(cli(["run", "x"], { cwd: unignored.root, home: unignored.home, env: { PATH: fake.path } }).code).toBe(1);

    const otherBroken = setup(mutated((c) => delete c["profiles"].strong.api_key));
    expect(otherBroken.go(["do x"]).code).toBe(3);
    expect(fake.called() || otherBroken.fake.called()).toBe(false);
  });
});

describe("worker environment", () => {
  const parent = {
    ANTHROPIC_API_KEY: "parent-key",
    ANTHROPIC_AUTH_TOKEN: "parent-token",
    CLAUDE_CODE_OAUTH_TOKEN: "parent-oauth",
    ANTHROPIC_BASE_URL: "http://parent.example",
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_USE_VERTEX: "1",
    CLAUDE_CODE_USE_FOUNDRY: "1",
    UNRELATED: "kept",
  };

  it("BR-9: inherited credentials are dropped and the profile's provider takes their place", () => {
    const s = setup();
    expect(s.go(["do x"], { env: parent }).code).toBe(0);
    const env = s.fake.read().env;
    expect(env["ANTHROPIC_BASE_URL"]).toBe("http://127.0.0.1:1/cheap");
    expect(env["ANTHROPIC_AUTH_TOKEN"]).toBe("sk-cheap-SECRET");
    for (const k of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]) {
      expect(env[k]).toBeUndefined();
    }
    expect(env["UNRELATED"]).toBe("kept");
    expect(env["CLAUDE_DELEGATE_CHILD"]).toBe("1");
  });

  it("BR-9: x-api-key profiles get ANTHROPIC_API_KEY and no bearer token", () => {
    const s = setup();
    s.go(["--profile", "strong", "do x"], { env: parent });
    const env = s.fake.read().env;
    expect(env["ANTHROPIC_API_KEY"]).toBe("sk-strong-SECRET");
    expect(env["ANTHROPIC_AUTH_TOKEN"]).toBeUndefined();
  });

  it("BR-9: every model alias maps to a model the provider serves; timeout and env pass through", () => {
    const s = setup(
      mutated((c) => {
        c["profiles"].cheap.models = { haiku: "tiny" };
        c["profiles"].cheap.timeout_ms = 600000;
        c["profiles"].cheap.env = { X: 2 };
      }),
    );
    s.go(["do x"]);
    const env = s.fake.read().env;
    expect(env["ANTHROPIC_MODEL"]).toBe("small-model");
    expect(env["ANTHROPIC_DEFAULT_HAIKU_MODEL"]).toBe("tiny");
    expect(env["ANTHROPIC_SMALL_FAST_MODEL"]).toBe("tiny");
    for (const k of ["ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"]) {
      expect(env[k]).toBe("small-model");
    }
    expect(env["API_TIMEOUT_MS"]).toBe("600000");
    expect(env["X"]).toBe("2");
  });

  it("BR-9: the same provider variables go in a private --settings file that is gone afterwards; no key on the command line", () => {
    const s = setup();
    s.go(["do x"], { env: parent });
    const rec = s.fake.read();
    expect(rec.settingsMode).toBe("600");
    const provider = Object.fromEntries(Object.entries(rec.settings!.env));
    for (const [k, v] of Object.entries(provider)) expect(rec.env[k]).toBe(v);
    expect(provider["ANTHROPIC_AUTH_TOKEN"]).toBe("sk-cheap-SECRET");
    expect(provider["CLAUDE_DELEGATE_CHILD"]).toBeUndefined();
    expect(existsSync(rec.settingsPath!)).toBe(false);
    expect(rec.argv.join(" ")).not.toContain("SECRET");
  });
});

describe("subscription worker", () => {
  const parent = {
    ANTHROPIC_API_KEY: "parent-key",
    ANTHROPIC_AUTH_TOKEN: "parent-token",
    CLAUDE_CODE_OAUTH_TOKEN: "sub-oauth",
    ANTHROPIC_BASE_URL: "https://other.example",
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_USE_VERTEX: "1",
    CLAUDE_CODE_USE_FOUNDRY: "1",
  };
  const withSub = (sub: Cfg) => setup(mutated((c) => (c["profiles"].sub = sub)));

  it("BR-20: keeps the owner's OAuth login, drops third-party credentials and switches, and passes the model", () => {
    const s = withSub({ subscription: true, model: "opus" });
    expect(s.go(["-p", "sub", "do x"], { env: parent }).code).toBe(0);
    const { env, argv, settings } = s.fake.read();
    expect(env["CLAUDE_CODE_OAUTH_TOKEN"]).toBe("sub-oauth");
    expect(env["ANTHROPIC_MODEL"]).toBe("opus");
    for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]) {
      expect(env[k]).toBeUndefined();
    }
    expect(argv.slice(5, 7)).toEqual(["--model", "opus"]);
    expect(settings!.env).toEqual({ ANTHROPIC_MODEL: "opus" });
    expect(env["CLAUDE_DELEGATE_PROFILE"]).toBe("sub");
  });

  it("BR-20: without a model there is no --model and no model variables; stderr says model=default", () => {
    const s = withSub({ subscription: true });
    const r = s.go(["-p", "sub", "do x"]);
    expect(r.code).toBe(0);
    const { env, argv } = s.fake.read();
    expect(argv).not.toContain("--model");
    for (const k of ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"]) {
      expect(env[k]).toBeUndefined();
    }
    expect(r.stderr).toContain("model=default");
  });

  it("BR-20: only the model aliases that are written are set", () => {
    const s = withSub({ subscription: true, model: "opus", models: { haiku: "haiku" } });
    s.go(["-p", "sub", "do x"]);
    const env = s.fake.read().env;
    expect(env["ANTHROPIC_DEFAULT_HAIKU_MODEL"]).toBe("haiku");
    expect(env["ANTHROPIC_SMALL_FAST_MODEL"]).toBe("haiku");
    expect(env["ANTHROPIC_DEFAULT_SONNET_MODEL"]).toBeUndefined();
    expect(env["ANTHROPIC_DEFAULT_OPUS_MODEL"]).toBeUndefined();
  });

  it("BR-20: the owner record covers what was dropped but not the kept OAuth login", () => {
    const s = withSub({ subscription: true, model: "opus" });
    s.go(["-p", "sub", "do x"], { env: parent });
    const owner = JSON.parse(s.fake.read().env["CLAUDE_DELEGATE_OWNER_ENV"]!);
    expect(owner["ANTHROPIC_BASE_URL"]).toBe("https://other.example");
    expect(owner["ANTHROPIC_API_KEY"]).toBe("parent-key");
    expect(owner["ANTHROPIC_MODEL"]).toBeNull();
    expect("CLAUDE_CODE_OAUTH_TOKEN" in owner).toBe(false);
    expect(s.fake.read().env["CANON_SUBAGENT"]).toMatch(/^delegate-[0-9a-f]{8}$/); // a subscription worker is named for canon too
    expect(owner["CANON_SUBAGENT"]).toBeNull();
    expect(s.fake.read().env["CANON_WORKER_PROFILE"]).toBe("sub"); // canon tells a worker that may design by it
  });

  it("BR-20: a third-party profile in the same config still drops the OAuth login", () => {
    const s = withSub({ subscription: true });
    s.go(["-p", "cheap", "do x"], { env: parent });
    const env = s.fake.read().env;
    expect(env["CLAUDE_CODE_OAUTH_TOKEN"]).toBeUndefined();
    expect(env["ANTHROPIC_BASE_URL"]).toBe("http://127.0.0.1:1/cheap");
  });
});

/** The system prompt the worker got, wherever --append-system-prompt sits. */
const systemPrompt = (argv: string[]) => argv[argv.indexOf("--append-system-prompt") + 1]!;

describe("worker guidance", () => {
  it("BR-19: every worker is told to stop after the same failure twice and never to bypass a check", () => {
    const s = setup();
    s.go(["do x"]);
    const prompt = systemPrompt(s.fake.read().argv);
    expect(prompt).toContain("twice in a row");
    expect(prompt).toContain("the command that failed");
    expect(prompt).toContain("loosening a timeout");
    expect(prompt).toContain("raising a retry count");
    expect(prompt).toContain("skipping or disabling a check");
    // reason: BR-19, without -r there is no session name to message, so the report goes in the final reply.
    expect(prompt).not.toContain("SendMessage");
  });

  it("BR-19: with -r the failure is reported to the starting session by SendMessage", () => {
    const s = setup();
    s.go(["-r", "main", "do x"]);
    const prompt = systemPrompt(s.fake.read().argv);
    expect(prompt).toContain('SendMessage (to: "main")');
    expect(prompt).toContain("twice in a row");
    expect(prompt).toContain("do not SendMessage the final result");
  });
});

describe("worker command line", () => {
  it("BR-9: the worker carries CANON_WORKER_PROFILE set to the chosen profile, so canon can tell a worker that may design, and the owner record has its parent value", () => {
    const s = setup();
    s.go(["do x"]);
    const { env } = s.fake.read();
    expect(env["CANON_WORKER_PROFILE"]).toBe(env["CLAUDE_DELEGATE_PROFILE"]);
    expect(env["CANON_WORKER_PROFILE"]).toBeTruthy();
    expect(JSON.parse(env["CLAUDE_DELEGATE_OWNER_ENV"]!)["CANON_WORKER_PROFILE"]).toBeNull();
  });

  it("BR-9: without -n the worker carries CANON_SUBAGENT=delegate-<first 8 of its session id>, and the owner record has its parent value", () => {
    const s = setup();
    s.go(["do x"]);
    const { argv, env } = s.fake.read();
    const id = argsAfterSettings(argv)[1]!;
    expect(env["CANON_SUBAGENT"]).toBe(`delegate-${id.slice(0, 8)}`);
    expect(env["CANON_SUBAGENT"]).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.parse(env["CLAUDE_DELEGATE_OWNER_ENV"]!)["CANON_SUBAGENT"]).toBeNull();
    // a resumed worker has the same session id, so the same name
    expect(workerName("0f3c9a1e-2b4d-4c6e-8f00-123456789abc")).toBe("delegate-0f3c9a1e");
  });

  it("BR-9: with -n the worker's canon name is that name, so the owner can delegate a change to it before it starts; a name canon refuses is a usage error and starts nothing", () => {
    const s = setup();
    expect(s.go(["-n", "gate-fix", "do x"]).code).toBe(0);
    const { env } = s.fake.read();
    expect(env["CANON_SUBAGENT"]).toBe("gate-fix");
    expect(JSON.parse(env["CLAUDE_DELEGATE_OWNER_ENV"]!)["CANON_SUBAGENT"]).toBeNull();
    expect(workerName("0f3c9a1e-2b4d-4c6e-8f00-123456789abc", "gate-fix")).toBe("gate-fix");

    const bad = setup();
    const r = bad.go(["-n", "gate fix", "do x"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('-n "gate fix"');
    expect(bad.fake.called()).toBe(false);
  });

  it("BR-10: the default command line, with a fresh session id and the prompt after --", () => {
    const s = setup();
    s.go(["do x"]);
    const { argv, stdin } = s.fake.read();
    expect(argv.slice(0, 7)).toEqual(["-p", "--output-format", "json", "--permission-mode", "bypassPermissions", "--model", "small-model"]);
    expect(argv[7]).toBe("--settings");
    const rest = argsAfterSettings(argv);
    expect(rest[0]).toBe("--session-id");
    expect(rest[1]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    // reason: BR-10, the system prompt is always there; without -r it names no session to message.
    expect(rest[2]).toBe("--append-system-prompt");
    expect(rest[3]).not.toContain("SendMessage");
    expect(rest.slice(4)).toEqual(["--", "do x"]);
    expect(stdin).toBe("");
  });

  it("BR-10: --model is passed only when the profile has a model", () => {
    const s = setup(mutated((c) => (c["profiles"].sub = { subscription: true })));
    s.go(["-p", "sub", "do x"]);
    const argv = s.fake.read().argv;
    expect(argv.slice(0, 6)).toEqual(["-p", "--output-format", "json", "--permission-mode", "bypassPermissions", "--settings"]);
  });

  it("BR-10: the profile's permission mode beats the top-level one", () => {
    const top = setup(mutated((c) => (c["permission_mode"] = "acceptEdits")));
    top.go(["do x"]);
    expect(top.fake.read().argv[4]).toBe("acceptEdits");
    const both = setup(mutated((c) => ((c["permission_mode"] = "acceptEdits"), (c["profiles"].cheap.permission_mode = "plan"))));
    both.go(["do x"]);
    expect(both.fake.read().argv[4]).toBe("plan");
  });

  it("BR-10: --resume, -n, -w, -r and extra_args land where they should", () => {
    const s = setup(mutated((c) => (c["profiles"].cheap.extra_args = ["--max-turns", "3"])));
    s.go(["--resume", "abc", "-n", "w1", "-w", "wt1", "-r", "main", "do x"]);
    const rest = argsAfterSettings(s.fake.read().argv);
    expect(rest.slice(0, 6)).toEqual(["--resume", "abc", "-n", "w1", "-w", "wt1"]);
    expect(rest).not.toContain("--session-id");
    expect(rest[6]).toBe("--append-system-prompt");
    expect(rest[7]).toContain('"main"');
    expect(rest[7]).toContain("SendMessage");
    expect(rest.filter((a) => a === "--append-system-prompt")).toHaveLength(1);
    expect(rest.slice(8)).toEqual(["--max-turns", "3", "--", "do x"]);
  });

  it("BR-10: effort becomes --effort before extra_args, and is absent when not set", () => {
    const none = setup();
    none.go(["do x"]);
    expect(none.fake.read().argv).not.toContain("--effort");

    const s = setup(mutated((c) => (c["profiles"].cheap.effort = "low")));
    s.go(["do x"]);
    const rest = argsAfterSettings(s.fake.read().argv);
    expect(rest.slice(rest.indexOf("--append-system-prompt") + 2)).toEqual(["--effort", "low", "--", "do x"]);

    const sub = setup(mutated((c) => (c["profiles"].sub = { subscription: true, effort: "max" })));
    sub.go(["-p", "sub", "do x"]);
    const subRest = argsAfterSettings(sub.fake.read().argv);
    expect(subRest.slice(subRest.indexOf("--append-system-prompt") + 2)).toEqual(["--effort", "max", "--", "do x"]);
  });

  it("BR-10: an --effort in extra_args comes after the effort field, so it wins", () => {
    const s = setup(mutated((c) => ((c["profiles"].cheap.effort = "low"), (c["profiles"].cheap.extra_args = ["--effort", "high", "--max-turns", "3"]))));
    s.go(["do x"]);
    const rest = argsAfterSettings(s.fake.read().argv);
    expect(rest.slice(rest.indexOf("--append-system-prompt") + 2)).toEqual(["--effort", "low", "--effort", "high", "--max-turns", "3", "--", "do x"]);
  });

  it("BR-10: an invalid effort exits 3 and starts no worker", () => {
    const s = setup(mutated((c) => (c["profiles"].cheap.effort = "lo")));
    const r = s.go(["do x"]);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain("effort");
    expect(s.fake.called()).toBe(false);
  });

  it("BR-10: -C picks the worker's directory; a missing one exits 4 without a worker", () => {
    const s = setup();
    mkdirSync(join(s.root, "sub"));
    s.go(["-C", "sub", "do x"]);
    expect(realpathSync(s.fake.read().cwd)).toBe(join(s.root, "sub"));
    const fresh = setup();
    expect(fresh.go(["-C", "/does/not/exist", "do x"]).code).toBe(4);
    expect(fresh.fake.called()).toBe(false);
  });

  it("BR-10: '-' reads the prompt from stdin, and a prompt starting with a dash stays a prompt", () => {
    const s = setup();
    s.go(["-"], { stdin: "from stdin" });
    expect(s.fake.read().argv.slice(-2)).toEqual(["--", "from stdin"]);
    s.go(["--", "-x starts with a dash"]);
    expect(s.fake.read().argv.slice(-2)).toEqual(["--", "-x starts with a dash"]);
  });
});

describe("output and exit code", () => {
  it("BR-11: worker stdout and exit code come back unchanged", () => {
    const s = setup();
    const ok = s.go(["do x"]);
    expect(ok.stdout).toBe('{"result":"ok"}');
    expect(ok.code).toBe(0);
    expect(s.go(["do x"], { env: { FAKE_CLAUDE_EXIT: "7" } }).code).toBe(7);
    expect(s.go(["do x"], { env: { FAKE_CLAUDE_SIGNAL: "SIGTERM" } }).code).toBe(143);
  });

  it("BR-11: one stderr line before the worker names profile, model, mode and session", () => {
    const s = setup();
    const r = s.go(["do x"]);
    const session = argsAfterSettings(s.fake.read().argv)[1];
    expect(r.stderr.split("\n")[0]).toBe(`delegate: profile=cheap model=small-model mode=bypassPermissions session=${session}`);
    expect(s.go(["--resume", "abc", "do x"]).stderr).toContain("session=abc");
  });

  it("BR-11: a signal to delegate reaches the worker, and the settings file is still removed", async () => {
    for (const [sig, code] of [["SIGQUIT", 131], ["SIGTERM", 143]] as const) {
      const s = setup();
      // reason: BR-11, spawned directly (not through a shell's background job) so SIGQUIT keeps its default action.
      const proc = Bun.spawn([process.execPath, MAIN, "run", "do x"], {
        cwd: s.root,
        env: { PATH: s.fake.path, HOME: s.home, TMPDIR: process.env["TMPDIR"] ?? "/tmp", FAKE_CLAUDE_WAIT: "1" },
        stdout: "pipe",
        stderr: "pipe",
      });
      // reason: `delegate run` and its fake claude never exit on their own, so whatever throws below, both are killed (C-12);
      // a SIGKILLed test runner skips this, and the fake's own 60 s deadline ends the pair
      try {
        for (let i = 0; i < 500 && !s.fake.called(); i++) await Bun.sleep(50); // reason: up to 25 s for two bun processes to start under parallel load, below the 30 s test timeout
        const settings = s.fake.read().settingsPath!;
        expect(existsSync(settings)).toBe(true);
        proc.kill(sig);
        expect(await proc.exited).toBe(code);
        expect(s.fake.signalled()).toBe(sig);
        expect(existsSync(settings)).toBe(false);
      } finally {
        const worker = s.fake.pid();
        if (worker !== null) killQuietly(worker);
        killQuietly(proc.pid);
      }
    }
  }, 20_000);

  it("BR-11: without claude on PATH, exit 4", () => {
    const { root, home } = repo();
    configure(root, home);
    const r = cli(["run", "do x"], { cwd: root, home, env: { PATH: "/usr/bin:/bin" } });
    expect(r.code).toBe(4);
    expect(r.stderr).toContain("claude");
  });
});
