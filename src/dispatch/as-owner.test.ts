import { describe, expect, it } from "bun:test";
import { cli, configure, fakeClaude, repo } from "../kernel/testkit.ts";

/** KEY=VALUE lines of `env` output as a map. */
function envMap(stdout: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of stdout.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) map[line.slice(0, i)] = line.slice(i + 1);
  }
  return map;
}

const record = (value: Record<string, string | null>) => JSON.stringify(value);

describe("as-owner environment", () => {
  it("BR-17: a worker environment is restored to the owner's, and the worker markers are gone", () => {
    const { root, home } = repo();
    const r = cli(["as-owner", "--", "env"], {
      cwd: root,
      home,
      env: {
        CLAUDE_DELEGATE_OWNER_ENV: record({
          ANTHROPIC_BASE_URL: "http://owner.example",
          ANTHROPIC_MODEL: null,
          ANTHROPIC_AUTH_TOKEN: null,
          CLAUDE_DELEGATE_CHILD: null,
          CLAUDE_DELEGATE_PROFILE: null,
          CANON_SUBAGENT: null,
        }),
        CLAUDE_DELEGATE_CHILD: "1",
        CLAUDE_DELEGATE_PROFILE: "cheap",
        CANON_SUBAGENT: "delegate-0f3c9a1e",
        ANTHROPIC_BASE_URL: "http://provider.example",
        ANTHROPIC_MODEL: "provider-model",
        ANTHROPIC_AUTH_TOKEN: "provider-key",
        UNRELATED: "kept",
      },
    });
    expect(r.code).toBe(0);
    const env = envMap(r.stdout);
    expect(env["ANTHROPIC_BASE_URL"]).toBe("http://owner.example");
    expect(env["ANTHROPIC_MODEL"]).toBeUndefined();
    expect(env["ANTHROPIC_AUTH_TOKEN"]).toBeUndefined();
    expect(env["CLAUDE_DELEGATE_CHILD"]).toBeUndefined();
    expect(env["CLAUDE_DELEGATE_PROFILE"]).toBeUndefined();
    expect(env["CANON_SUBAGENT"]).toBeUndefined(); // the owner is not the worker canon names
    expect(env["CLAUDE_DELEGATE_OWNER_ENV"]).toBeUndefined();
    expect(env["UNRELATED"]).toBe("kept");
  });

  it("BR-17: outside a worker there is no record and the environment passes through unchanged", () => {
    const { root, home } = repo();
    const r = cli(["as-owner", "--", "env"], {
      cwd: root,
      home,
      env: { ANTHROPIC_BASE_URL: "http://provider.example", MARKER: "here" },
    });
    expect(r.code).toBe(0);
    const env = envMap(r.stdout);
    expect(env["ANTHROPIC_BASE_URL"]).toBe("http://provider.example");
    expect(env["MARKER"]).toBe("here");
  });

  it("BR-17: an unreadable record exits 4 with a message and runs nothing", () => {
    const { root, home } = repo();
    for (const bad of ["oops", "[1]", "null", '{"A":1}', '{"A":true}']) {
      const r = cli(["as-owner", "--", "echo", "ran"], { cwd: root, home, env: { CLAUDE_DELEGATE_OWNER_ENV: bad } });
      expect({ bad, code: r.code }).toEqual({ bad, code: 4 });
      expect(r.stderr).toContain("CLAUDE_DELEGATE_OWNER_ENV");
      expect(r.stdout).not.toContain("ran");
    }
  });

  it("BR-9: the worker's record holds the parent's original values, absent ones as null", () => {
    const { root, home } = repo();
    configure(root, home);
    const fake = fakeClaude();
    expect(
      cli(["run", "do x"], {
        cwd: root,
        home,
        env: {
          PATH: fake.path,
          ANTHROPIC_API_KEY: "parent-key",
          ANTHROPIC_BASE_URL: "http://parent.example",
          UNRELATED: "kept",
        },
      }).code,
    ).toBe(0);
    const seen = fake.read();
    const owner = JSON.parse(seen.env["CLAUDE_DELEGATE_OWNER_ENV"]!) as Record<string, string | null>;
    expect(owner["ANTHROPIC_API_KEY"]).toBe("parent-key");
    expect(owner["ANTHROPIC_BASE_URL"]).toBe("http://parent.example");
    expect(owner["ANTHROPIC_AUTH_TOKEN"]).toBeNull();
    expect(owner["ANTHROPIC_MODEL"]).toBeNull();
    expect(owner["CLAUDE_DELEGATE_CHILD"]).toBeNull();
    expect(owner["CLAUDE_DELEGATE_PROFILE"]).toBeNull();
    expect(owner["CLAUDE_DELEGATE_OWNER_ENV"]).toBeUndefined();
    expect(owner["UNRELATED"]).toBeUndefined();
    expect(seen.settings!.env["CLAUDE_DELEGATE_OWNER_ENV"]).toBeUndefined();
  });
});

describe("as-owner command line", () => {
  const { root, home } = repo();
  const go = (...args: string[]) => cli(["as-owner", ...args], { cwd: root, home });

  it("BR-18: the command after -- runs, and its exit code and output come back unchanged", () => {
    const ok = go("--", "echo", "ok");
    expect(ok.code).toBe(0);
    expect(ok.stdout).toBe("ok\n");
    expect(go("--", "sh", "-c", "exit 7").code).toBe(7);
    const both = go("--", "sh", "-c", "echo out; echo err >&2");
    expect(both.stdout).toBe("out\n");
    expect(both.stderr).toBe("err\n");
    expect(go("--", "echo", "--help").stdout).toBe("--help\n");
    const missing = go("--", "no-such-command-xyz");
    expect(missing.code).toBe(4);
    expect(missing.stderr).toContain("no-such-command-xyz");
  });

  it("BR-18: stdin reaches the command", () => {
    const r = cli(["as-owner", "--", "cat"], { cwd: root, home, stdin: "hello" });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("hello");
  });

  it("BR-18: a missing --, nothing after --, or --help", () => {
    for (const args of [[], ["--"], ["echo", "ok"]]) {
      const r = go(...args);
      expect({ args, code: r.code }).toEqual({ args, code: 2 });
      expect(r.stderr.startsWith("delegate: ")).toBe(true);
      expect(r.stderr).toContain("as-owner");
    }
    const help = go("--help");
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("as-owner");
  });
});
