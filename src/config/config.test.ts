import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_REL, cli, configure, goodConfig, repo, sh, tmp, writeJson } from "../kernel/testkit.ts";

const okLine = (stderr: string) => stderr.split("\n").find((l) => l.startsWith("config ok: "));

describe("config location", () => {
  it("BR-3: a subdirectory and a linked worktree both read the main checkout's config", () => {
    const { root, home } = repo();
    configure(root, home);
    mkdirSync(join(root, "src"));
    const fromSub = cli(["check"], { cwd: join(root, "src"), home });
    expect(fromSub.code).toBe(0);
    expect(okLine(fromSub.stderr)).toBe(`config ok: ${join(root, CONFIG_REL)}`);

    const wt = join(tmp(), "wt");
    sh(root, ["git", "worktree", "add", "-q", "-b", "side", wt], home);
    expect(existsSync(join(wt, CONFIG_REL))).toBe(false);
    const fromWorktree = cli(["check"], { cwd: wt, home });
    expect(fromWorktree.code).toBe(0);
    expect(okLine(fromWorktree.stderr)).toBe(`config ok: ${join(root, CONFIG_REL)}`);
  });

  it("BR-3: --project wins over CLAUDE_PROJECT_DIR, which wins over the git checkout", () => {
    const a = repo();
    configure(a.root, a.home);
    const b = repo();
    const viaOption = cli(["check", "--project", a.root], {
      cwd: b.root,
      home: a.home,
      env: { CLAUDE_PROJECT_DIR: b.root },
    });
    expect(okLine(viaOption.stderr)).toBe(`config ok: ${join(a.root, CONFIG_REL)}`);

    const viaEnv = cli(["check"], { cwd: b.root, home: a.home, env: { CLAUDE_PROJECT_DIR: a.root } });
    expect(okLine(viaEnv.stderr)).toBe(`config ok: ${join(a.root, CONFIG_REL)}`);
  });

  it("BR-3: CLAUDE_PROJECT_DIR in a linked worktree resolves to the main checkout; outside git it is used as is", () => {
    const { root, home } = repo();
    configure(root, home);
    const wt = join(tmp(), "wt");
    sh(root, ["git", "worktree", "add", "-q", "-b", "side", wt], home);
    const elsewhere = tmp();
    const viaWorktree = cli(["check"], { cwd: elsewhere, home, env: { CLAUDE_PROJECT_DIR: wt } });
    expect(viaWorktree.code).toBe(0);
    expect(okLine(viaWorktree.stderr)).toBe(`config ok: ${join(root, CONFIG_REL)}`);

    const plain = tmp();
    writeJson(join(plain, CONFIG_REL), goodConfig);
    const viaPlain = cli(["check"], { cwd: elsewhere, home, env: { CLAUDE_PROJECT_DIR: plain } });
    expect(viaPlain.code).toBe(0);
    expect(okLine(viaPlain.stderr)).toBe(`config ok: ${join(plain, CONFIG_REL)}`);
  });

  it("BR-3: outside git the current directory is the root; a missing --project directory exits 4", () => {
    const dir = tmp();
    writeJson(join(dir, CONFIG_REL), goodConfig);
    const r = cli(["check"], { cwd: dir, home: tmp() });
    expect(r.code).toBe(0);
    expect(okLine(r.stderr)).toBe(`config ok: ${join(dir, CONFIG_REL)}`);

    expect(cli(["check", "--project", join(dir, "nope")], { cwd: dir, home: dir }).code).toBe(4);
  });
});

describe("delegate check", () => {
  it("BR-4: lists every profile sorted, marks the default, and never prints a key", () => {
    const { root, home } = repo();
    configure(root, home);
    const r = cli(["check"], { cwd: root, home });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(
      "* cheap\tmodel=small-model\tbase_url=http://127.0.0.1:1/cheap\n" +
        "  strong\tmodel=big-model\tbase_url=http://127.0.0.1:1/strong\n",
    );
    expect(r.stdout + r.stderr).not.toContain("SECRET");
  });

  it("BR-4: lists every problem at once with exit 3, still without keys", () => {
    const { root, home } = repo();
    const bad = structuredClone(goodConfig) as Record<string, any>;
    delete bad["profiles"].cheap.api_key;
    bad["profiles"].strong.auth_header = "weird";
    configure(root, home, bad);
    const r = cli(["check"], { cwd: root, home });
    expect(r.code).toBe(3);
    expect(r.stderr).toContain(`profile "cheap": "api_key"`);
    expect(r.stderr).toContain(`profile "strong": "auth_header"`);
    expect(r.stdout + r.stderr).not.toContain("SECRET");
  });

  it("BR-4: each field is held to its type, on both sides of the boundary", () => {
    const cases: [(c: Record<string, any>) => void, number, string][] = [
      [(c) => (c["default"] = "nope"), 3, `"default"`],
      [(c) => (c["profiles"] = {}), 3, `"profiles"`],
      [(c) => (c["profiles"].cheap.timeout_ms = 0), 3, `"timeout_ms"`],
      [(c) => (c["profiles"].cheap.timeout_ms = 1), 0, ""],
      [(c) => (c["route_agent_tool"] = "false"), 3, `"route_agent_tool"`],
      [(c) => (c["route_agent_tool"] = false), 0, ""],
      [(c) => (c["profiles"].cheap.models = { haiku: "" }), 3, `"models.haiku"`],
      [(c) => (c["profiles"].cheap.models = { tiny: "x" }), 3, `"models.tiny"`],
      [(c) => (c["profiles"].cheap.models = { haiku: "small", subagent: "big" }), 0, ""],
      [(c) => (c["profiles"].cheap.env = { A: "1", B: 2 }), 0, ""],
      [(c) => (c["profiles"].cheap.env = { A: true }), 3, `"env.A"`],
      [(c) => (c["profiles"].cheap.extra_args = ["--max-turns", 3]), 3, `"extra_args"`],
      [(c) => (c["profiles"].cheap.extra_args = ["--max-turns", "3"]), 0, ""],
      [(c) => (c["profiles"].cheap.effort = "lo"), 3, `profile "cheap": "effort"`],
      [(c) => (c["profiles"].cheap.effort = 5), 3, `"effort"`],
      [(c) => (c["profiles"].cheap.effort = "low"), 0, ""],
      [(c) => (c["profiles"].cheap.effort = "xhigh"), 0, ""],
      [(c) => (c["profiles"].sub = { subscription: true, effort: "max" }), 0, ""],
      [(c) => (c["profiles"].sub = { subscription: true, effort: "ultra" }), 3, `profile "sub": "effort"`],
    ];
    for (const [mutate, code, named] of cases) {
      const { root, home } = repo();
      const cfg = structuredClone(goodConfig) as Record<string, any>;
      mutate(cfg);
      configure(root, home, cfg);
      const r = cli(["check"], { cwd: root, home });
      expect({ code: r.code, named: r.stderr.includes(named) }).toEqual({ code, named: true });
    }
  });

  it("BR-4: a subscription profile shows as such, descriptions are listed, and provider fields are refused there", () => {
    const { root, home } = repo();
    const cfg = structuredClone(goodConfig) as Record<string, any>;
    cfg["profiles"].sub = { subscription: true, description: "hard design work" };
    cfg["profiles"].cheap.description = "routine coding";
    configure(root, home, cfg);
    const r = cli(["check"], { cwd: root, home });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(
      "* cheap\tmodel=small-model\tbase_url=http://127.0.0.1:1/cheap\tdescription=routine coding\n" +
        "  strong\tmodel=big-model\tbase_url=http://127.0.0.1:1/strong\n" +
        "  sub\tmodel=default\tsubscription\tdescription=hard design work\n",
    );

    const cases: [(p: Record<string, any>) => void, number, string][] = [
      [(p) => (p["base_url"] = "http://x"), 3, `profile "sub": "base_url"`],
      [(p) => (p["api_key"] = "k"), 3, `profile "sub": "api_key"`],
      [(p) => (p["auth_header"] = "bearer"), 3, `profile "sub": "auth_header"`],
      [(p) => (p["subscription"] = "yes"), 3, `"subscription"`],
      [(p) => (p["description"] = ""), 3, `"description"`],
      [(p) => (p["description"] = "two\nlines"), 3, `"description"`],
      [(p) => (p["model"] = ""), 3, `profile "sub": "model"`],
      [(p) => (p["model"] = "opus"), 0, ""],
      // reason: BR-4, subscription false is a third-party profile, so its provider fields are required again.
      [(p) => (p["subscription"] = false), 3, `profile "sub": "base_url"`],
    ];
    for (const [mutate, code, named] of cases) {
      const t = repo();
      const c = structuredClone(goodConfig) as Record<string, any>;
      c["profiles"].sub = { subscription: true };
      mutate(c["profiles"].sub);
      configure(t.root, t.home, c);
      const out = cli(["check"], { cwd: t.root, home: t.home });
      expect({ code: out.code, named: out.stderr.includes(named) }).toEqual({ code, named: true });
    }
  });

  it("BR-4: effort is listed right after model, for third-party and subscription profiles", () => {
    const { root, home } = repo();
    const cfg = structuredClone(goodConfig) as Record<string, any>;
    cfg["profiles"].cheap.effort = "low";
    cfg["profiles"].sub = { subscription: true, effort: "max" };
    configure(root, home, cfg);
    const r = cli(["check"], { cwd: root, home });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(
      "* cheap\tmodel=small-model\teffort=low\tbase_url=http://127.0.0.1:1/cheap\n" +
        "  strong\tmodel=big-model\tbase_url=http://127.0.0.1:1/strong\n" +
        "  sub\tmodel=default\teffort=max\tsubscription\n",
    );
  });

  it("BR-4: a file that is not JSON, or not an object, exits 3", () => {
    for (const content of ["{oops", "[]"]) {
      const { root, home } = repo();
      configure(root, home, content);
      expect(cli(["check"], { cwd: root, home }).code).toBe(3);
    }
  });
});

describe("git guard", () => {
  it("BR-5: an ignore rule in .gitignore or .git/info/exclude lets it through", () => {
    const viaGitignore = repo();
    configure(viaGitignore.root, viaGitignore.home);
    expect(cli(["check"], { cwd: viaGitignore.root, home: viaGitignore.home }).code).toBe(0);

    const viaExclude = repo();
    writeJson(join(viaExclude.root, CONFIG_REL), goodConfig);
    writeFileSync(join(viaExclude.root, ".git/info/exclude"), `/${CONFIG_REL}\n`);
    expect(cli(["check"], { cwd: viaExclude.root, home: viaExclude.home }).code).toBe(0);
  });

  it("BR-5: a config git would commit, or has committed, is refused with exit 1 and the fix", () => {
    const notIgnored = repo();
    writeJson(join(notIgnored.root, CONFIG_REL), goodConfig);
    const a = cli(["check"], { cwd: notIgnored.root, home: notIgnored.home });
    expect(a.code).toBe(1);
    expect(a.stderr).toContain("info/exclude");
    expect(a.stdout).toBe("");

    const tracked = repo();
    configure(tracked.root, tracked.home);
    sh(tracked.root, ["git", "add", "-f", CONFIG_REL], tracked.home);
    sh(tracked.root, ["git", "commit", "-q", "-m", "oops"], tracked.home);
    const b = cli(["check"], { cwd: tracked.root, home: tracked.home });
    expect(b.code).toBe(1);
    // reason: BR-5 — the hint is a runnable command, which may carry `-C <root>` between git and rm
    expect(b.stderr).toMatch(/git .*rm --cached/);
  });

  it("BR-5: outside a git repository there is nothing to guard", () => {
    const dir = tmp();
    writeJson(join(dir, CONFIG_REL), goodConfig);
    expect(cli(["check"], { cwd: dir, home: tmp() }).code).toBe(0);
  });
});

describe("delegate init", () => {
  const template = (home: string) => join(home, ".claude/delegate.template.json");

  it("BR-6: copies the template with mode 600 and ignores it through .git/info/exclude only", () => {
    const { root, home } = repo();
    writeJson(template(home), goodConfig);
    const r = cli(["init"], { cwd: root, home });
    expect(r.code).toBe(0);
    const cfg = join(root, CONFIG_REL);
    expect(JSON.parse(readFileSync(cfg, "utf8"))).toEqual(goodConfig);
    expect(statSync(cfg).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(root, ".git/info/exclude"), "utf8")).toContain(`\n/${CONFIG_REL}\n`);
    expect(sh(root, ["git", "status", "--porcelain"], home)).toBe("");
    expect(r.stdout).toContain("* cheap");
  });

  it("BR-6: a second run exits 5 and keeps the file; --force overwrites without a second exclude line", () => {
    const { root, home } = repo();
    writeJson(template(home), goodConfig);
    cli(["init"], { cwd: root, home });
    const cfg = join(root, CONFIG_REL);
    writeFileSync(cfg, JSON.stringify({ ...goodConfig, default: "strong" }));
    const again = cli(["init"], { cwd: root, home });
    expect(again.code).toBe(5);
    expect(again.stderr).toContain("kept");
    expect(JSON.parse(readFileSync(cfg, "utf8")).default).toBe("strong");

    expect(cli(["init", "--force"], { cwd: root, home }).code).toBe(0);
    expect(JSON.parse(readFileSync(cfg, "utf8")).default).toBe("cheap");
    const lines = readFileSync(join(root, ".git/info/exclude"), "utf8").split("\n");
    expect(lines.filter((l) => l === `/${CONFIG_REL}`)).toHaveLength(1);
  });

  it("BR-6: a project that already ignores it leaves .git/info/exclude alone", () => {
    const { root, home } = repo();
    // reason: BR-16, init also keeps .claude/settings.local.json out of git; ignoring both leaves exclude untouched.
    writeFileSync(join(root, ".gitignore"), `/${CONFIG_REL}\n/.claude/settings.local.json\n`);
    const before = readFileSync(join(root, ".git/info/exclude"), "utf8");
    writeJson(template(home), goodConfig);
    expect(cli(["init"], { cwd: root, home }).code).toBe(0);
    expect(readFileSync(join(root, ".git/info/exclude"), "utf8")).toBe(before);
  });

  it("BR-6: no template writes a FILL_ME skeleton and exits 3; an unfilled or invalid template exits 3", () => {
    const { root, home } = repo();
    const first = cli(["init"], { cwd: root, home });
    expect(first.code).toBe(3);
    expect(readFileSync(template(home), "utf8")).toContain("FILL_ME");
    expect(statSync(template(home)).mode & 0o777).toBe(0o600);
    expect(existsSync(join(root, CONFIG_REL))).toBe(false);

    expect(cli(["init"], { cwd: root, home }).code).toBe(3);
    expect(existsSync(join(root, CONFIG_REL))).toBe(false);

    const noModel = structuredClone(goodConfig) as Record<string, any>;
    delete noModel["profiles"].cheap.model;
    writeJson(template(home), noModel);
    const invalid = cli(["init"], { cwd: root, home });
    expect(invalid.code).toBe(3);
    expect(invalid.stderr).toContain(`"model"`);
    expect(existsSync(join(root, CONFIG_REL))).toBe(false);
  });

  it("BR-6: outside git it only writes the config", () => {
    const dir = tmp();
    const home = tmp();
    writeJson(template(home), goodConfig);
    expect(cli(["init"], { cwd: dir, home }).code).toBe(0);
    expect(existsSync(join(dir, CONFIG_REL))).toBe(true);
  });
});

describe("profile limits", () => {
  const withSub = (sub: Record<string, unknown>) => {
    const { root, home } = repo();
    const c = structuredClone(goodConfig) as Record<string, any>;
    c["profiles"].sub = sub;
    configure(root, home, c);
    return { root, home };
  };
  const check = (sub: Record<string, unknown>) => {
    const { root, home } = withSub(sub);
    return cli(["check"], { cwd: root, home });
  };

  it("BR-4: max_concurrent and requires_reason are listed on the profile line", () => {
    const r = check({ subscription: true, requires_reason: true, max_concurrent: 3, description: "hard design work" });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("  sub\tmodel=default\tsubscription\tmax_concurrent=3\trequires_reason\tdescription=hard design work\n");

    const off = check({ subscription: true, requires_reason: false, description: "hard design work" });
    expect(off.stdout).toContain("  sub\tmodel=default\tsubscription\tdescription=hard design work\n");
    expect(off.stdout).not.toContain("requires_reason");
  });

  it("BR-4: requires_reason must be a boolean and needs a description --why can quote", () => {
    for (const bad of ["yes", 1]) {
      const r = check({ subscription: true, requires_reason: bad });
      expect(r.code).toBe(3);
      expect(r.stderr).toContain("requires_reason");
    }
    const missing = check({ subscription: true, requires_reason: true });
    expect(missing.code).toBe(3);
    expect(missing.stderr).toContain("requires_reason");
    expect(missing.stderr).toContain("description");

    for (const d of ["。", ", ;"]) {
      const r = check({ subscription: true, requires_reason: true, description: d });
      expect(r.code).toBe(3);
      expect(r.stderr).toContain("requires_reason");
      expect(r.stderr).toContain("description");
      // reason: BR-4, a description with no segment is fine until requires_reason asks for one.
      expect(check({ subscription: true, description: d }).code).toBe(0);
    }
  });

  it("BR-4: requires_reason needs at least one segment without control characters, or no --why could quote it", () => {
    const tabOnly = check({ subscription: true, requires_reason: true, description: "hard\tdesign" });
    expect(tabOnly.code).toBe(3);
    expect(tabOnly.stderr).toContain("requires_reason");
    expect(tabOnly.stderr).toContain("description");

    // reason: BR-23, a reason cannot contain TAB, so a clean segment elsewhere is enough.
    expect(check({ subscription: true, requires_reason: true, description: "hard\tdesign, tricky debugging" }).code).toBe(0);
    expect(check({ subscription: true, description: "hard\tdesign" }).code).toBe(0);
  });

  it("BR-4: max_concurrent must be a positive integer", () => {
    for (const bad of [0, -1, 2.5, "3"]) {
      const r = check({ subscription: true, max_concurrent: bad });
      expect(r.code).toBe(3);
      expect(r.stderr).toContain("max_concurrent");
    }
    expect(check({ subscription: true, max_concurrent: 1 }).code).toBe(0);
  });
});
