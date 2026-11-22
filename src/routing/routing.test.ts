import { describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_REL, cli, configure, goodConfig, repo, sh, tmp, writeJson } from "../kernel/testkit.ts";

type Cfg = Record<string, any>;
const mutated = (f: (c: Cfg) => void): Cfg => {
  const c = structuredClone(goodConfig) as Cfg;
  f(c);
  return c;
};

const HOOK_INPUT = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { prompt: "x" } });

/** Runs a hook as Claude Code would: CLAUDE_PROJECT_DIR set, the event's JSON on stdin. */
function hook(event: string, project: string, home: string, env: Record<string, string> = {}, cwd = project, stdin = HOOK_INPUT) {
  return cli(["hook", event], { cwd, home, env: { CLAUDE_PROJECT_DIR: project, ...env }, stdin });
}

const defineAgent = (dir: string) => {
  mkdirSync(join(dir, ".claude", "agents"), { recursive: true });
  writeFileSync(join(dir, ".claude", "agents", "web-fetch.md"), "x");
};

const agentInput = (subagent_type: string) =>
  JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { prompt: "x", subagent_type } });

function decision(stdout: string): { denied: boolean; reason: string } {
  if (stdout === "") return { denied: false, reason: "" };
  const out = JSON.parse(stdout).hookSpecificOutput;
  expect(out.hookEventName).toBe("PreToolUse");
  expect(out.permissionDecision).toBe("deny");
  return { denied: true, reason: out.permissionDecisionReason as string };
}

/** A project with the given config (ignored by git), or none. */
function project(config?: unknown) {
  const { root, home } = repo();
  if (config !== undefined) configure(root, home, config);
  return { root, home };
}

describe("pre-agent", () => {
  it("BR-12: no config lets the Agent tool through with empty output", () => {
    const p = project();
    const r = hook("pre-agent", p.root, p.home);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
  });

  it("BR-12: only a boolean false in route_agent_tool lets it through", () => {
    const cases: [unknown, boolean][] = [
      [undefined, true],
      [true, true],
      [false, false],
      ["false", true],
      [null, true],
      [0, true],
      ["", true],
    ];
    for (const [value, denied] of cases) {
      const cfg = mutated((c) => (value === undefined ? delete c["route_agent_tool"] : (c["route_agent_tool"] = value)));
      const p = project(cfg);
      const r = hook("pre-agent", p.root, p.home);
      expect({ value, code: r.code, denied: decision(r.stdout).denied }).toEqual({ value, code: 0, denied });
    }
  });

  it("BR-12: a routed project's reason points to delegate run and the opt-out, without keys", () => {
    const p = project(goodConfig);
    const { reason } = decision(hook("pre-agent", p.root, p.home).stdout);
    expect(reason).toContain("delegate run");
    expect(reason).toContain("route_agent_tool");
    expect(reason).not.toContain("SECRET");
  });

  it("BR-12: route_agent_tool false wins even when the rest of the config is invalid", () => {
    const p = project(mutated((c) => ((c["route_agent_tool"] = false), delete c["profiles"].cheap.model)));
    expect(hook("pre-agent", p.root, p.home).stdout).toBe("");
  });

  it("BR-12: a broken or unignored config keeps the Agent tool blocked and says how to check", () => {
    const notJson = project("{oops");
    const a = decision(hook("pre-agent", notJson.root, notJson.home).stdout);
    expect(a.denied).toBe(true);
    expect(a.reason).toContain("delegate check");

    const unignored = repo();
    writeJson(join(unignored.root, CONFIG_REL), goodConfig);
    const b = decision(hook("pre-agent", unignored.root, unignored.home).stdout);
    expect(b.denied).toBe(true);
    expect(b.reason).toContain("delegate check");
    expect(b.reason).not.toContain("SECRET");
  });

  it("BR-12: inside a worker the Agent tool is always blocked", () => {
    const p = project();
    const r = decision(hook("pre-agent", p.root, p.home, { CLAUDE_DELEGATE_CHILD: "1" }).stdout);
    expect(r.denied).toBe(true);
    expect(r.reason).toContain("worker");
  });

  it("BR-12: a session started in a linked worktree is blocked by the main checkout's config", () => {
    const p = project(goodConfig);
    const wt = join(tmp(), "wt");
    sh(p.root, ["git", "worktree", "add", "-q", "-b", "side", wt], p.home);
    expect(decision(hook("pre-agent", wt, p.home).stdout).denied).toBe(true);
  });
});

describe("pre-agent web-fetch", () => {
  it("BR-12: the built-in web-fetch subagent is let through even where routing is on or in a worker", () => {
    const p = project(goodConfig);
    expect(decision(hook("pre-agent", p.root, p.home, {}, p.root, agentInput("web-fetch")).stdout).denied).toBe(false);
    expect(decision(hook("pre-agent", p.root, p.home, { CLAUDE_DELEGATE_CHILD: "1" }, p.root, agentInput("web-fetch")).stdout).denied).toBe(false);
  });
  it("BR-12: other subagent types, a custom web-fetch definition or unreadable input stay blocked", () => {
    const p = project(goodConfig);
    expect(decision(hook("pre-agent", p.root, p.home, {}, p.root, agentInput("general-purpose")).stdout).denied).toBe(true);
    expect(decision(hook("pre-agent", p.root, p.home, {}, p.root, "not json").stdout).denied).toBe(true);
    defineAgent(p.root);
    expect(decision(hook("pre-agent", p.root, p.home, {}, p.root, agentInput("web-fetch")).stdout).denied).toBe(true);
    const q = project(goodConfig);
    defineAgent(q.home);
    expect(decision(hook("pre-agent", q.root, q.home, {}, q.root, agentInput("web-fetch")).stdout).denied).toBe(true);
  });
});

describe("session-start", () => {
  it("BR-13: silent without a config or with routing turned off", () => {
    const none = project();
    const a = hook("session-start", none.root, none.home);
    expect(a.code).toBe(0);
    expect(a.stdout).toBe("");
    const off = project(mutated((c) => (c["route_agent_tool"] = false)));
    expect(hook("session-start", off.root, off.home).stdout).toBe("");
  });

  it("BR-13: a routed project hears that the Agent tool is blocked, which profiles exist, and how to check", () => {
    const p = project(goodConfig);
    const r = hook("session-start", p.root, p.home);
    expect(r.code).toBe(0);
    for (const s of ["Agent tool is blocked", "- cheap (model small-model)\n", "- strong (model big-model)\n", "default: cheap", "delegate check"]) {
      expect(r.stdout).toContain(s);
    }
    expect(r.stdout).not.toContain("SECRET");

    const noDefault = project(mutated((c) => delete c["default"]));
    expect(hook("session-start", noDefault.root, noDefault.home).stdout).toContain("default: none");
  });

  it("BR-13: each profile's description is listed so the main agent can pick one by -p", () => {
    const p = project(mutated((c) => (c["profiles"].sub = { subscription: true, description: "hard design work" })));
    const r = hook("session-start", p.root, p.home);
    expect(r.stdout).toContain("- sub (subscription): hard design work");
    expect(r.stdout).toContain("-p <name>");
    expect(r.stdout).toContain("if no description fits, use the default");
    const withModel = project(mutated((c) => (c["profiles"].sub = { subscription: true, model: "opus", description: "hard design work" })));
    expect(hook("session-start", withModel.root, withModel.home).stdout).toContain("- sub (subscription, model opus): hard design work");
  });

  it("BR-13: effort is listed after model, and only when the profile sets it", () => {
    const p = project(
      mutated((c) => {
        c["profiles"].cheap.effort = "low";
        c["profiles"].sub = { subscription: true, effort: "high" };
        c["profiles"].sub2 = { subscription: true, model: "opus", effort: "max", description: "hard" };
      }),
    );
    const out = hook("session-start", p.root, p.home).stdout;
    expect(out).toContain("- cheap (model small-model, effort low)");
    expect(out).toContain("- strong (model big-model)");
    expect(out).toContain("- sub (subscription, effort high)");
    expect(out).toContain("- sub2 (subscription, model opus, effort max): hard");
  });

  it("BR-13: a broken config is reported with its problems, still exit 0 and no keys", () => {
    const p = project(mutated((c) => delete c["profiles"].cheap.api_key));
    const r = hook("session-start", p.root, p.home);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("api_key");
    expect(r.stdout).toContain("delegate check");
    expect(r.stdout).not.toContain("SECRET");
  });

  it("BR-13: a worker is told to do the task itself, with its profile", () => {
    const p = project();
    const r = hook("session-start", p.root, p.home, { CLAUDE_DELEGATE_CHILD: "1", CLAUDE_DELEGATE_PROFILE: "cheap" });
    expect(r.stdout).toContain("worker");
    expect(r.stdout).toContain("cheap");
  });

  it("BR-13: every reminder that says the Agent tool is blocked names the built-in web-fetch exception (BR-12 item 0)", () => {
    const routed = project(goodConfig);
    const broken = project(mutated((c) => delete c["profiles"].cheap.api_key));
    const worker = project();
    const outs = [
      hook("session-start", routed.root, routed.home).stdout,
      hook("session-start", broken.root, broken.home).stdout,
      hook("session-start", worker.root, worker.home, { CLAUDE_DELEGATE_CHILD: "1", CLAUDE_DELEGATE_PROFILE: "cheap" }).stdout,
    ];
    for (const out of outs) expect(out).toContain("except the built-in web-fetch subagent");
  });

  it("BR-13: with a web-fetch agent defined in the project or under HOME, the reminder states no web-fetch exception", () => {
    const inProject = project(goodConfig);
    defineAgent(inProject.root);
    const inHome = project(goodConfig);
    defineAgent(inHome.home);
    for (const p of [inProject, inHome]) {
      const out = hook("session-start", p.root, p.home).stdout;
      expect(out).toContain("Agent tool is blocked");
      expect(out).not.toContain("web-fetch");
    }
    const worker = project();
    defineAgent(worker.home);
    const w = hook("session-start", worker.root, worker.home, { CLAUDE_DELEGATE_CHILD: "1", CLAUDE_DELEGATE_PROFILE: "cheap" }).stdout;
    expect(w).toContain("worker");
    expect(w).not.toContain("web-fetch");
  });
});

describe("session-start profile limits", () => {
  it("BR-13: at most N at once and needs --why are marked on the profile line, with what they mean", () => {
    const p = project(mutated((c) => (c["profiles"].sub = { subscription: true, description: "hard design work", requires_reason: true, max_concurrent: 3 })));
    const out = hook("session-start", p.root, p.home).stdout;
    expect(out).toContain("- sub (subscription, at most 3 at once, needs --why): hard design work");
    expect(out).toContain('--why "<reason>"');
    expect(out).toContain("queue");

    const both = project(
      mutated((c) => (c["profiles"].sub = { subscription: true, model: "opus", effort: "max", max_concurrent: 2, requires_reason: true, description: "hard design work" })),
    );
    expect(hook("session-start", both.root, both.home).stdout).toContain("- sub (subscription, model opus, effort max, at most 2 at once, needs --why): hard design work");

    const plain = project(mutated((c) => (c["profiles"].sub = { subscription: true, description: "hard design work" })));
    const plainOut = hook("session-start", plain.root, plain.home).stdout;
    expect(plainOut).not.toContain("at most");
    expect(plainOut).not.toContain("needs --why");
  });
});
