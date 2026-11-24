import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { cli, goodConfig, repo, tmp, writeJson } from "../kernel/testkit.ts";

const template = (home: string) => join(home, ".claude/delegate.template.json");
const base = ["--base-url", "https://provider.test/anthropic", "--model", "test-model"];

function set(home: string, args: string[], stdin = "sk-secret\n") {
  return cli(["provider", "set", ...args], { cwd: home, home, stdin });
}

describe("delegate provider set", () => {
  it("BR-30: creates the first provider as default with mode 600 and never prints its key", () => {
    const home = tmp();
    const r = set(home, ["main", ...base, "--description", "routine tasks"]);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(template(home));
    expect(r.stderr).toContain("delegate init");
    expect(r.stdout + r.stderr).not.toContain("sk-secret");
    expect(statSync(template(home)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(template(home), "utf8"))).toEqual({
      default: "main",
      profiles: {
        main: {
          description: "routine tasks",
          base_url: "https://provider.test/anthropic",
          api_key: "sk-secret",
          model: "test-model",
        },
      },
    });
  });

  it("BR-30: treats __proto__ as an ordinary profile name without changing the object prototype", () => {
    const home = tmp();
    const r = set(home, ["__proto__", ...base]);
    expect(r.code).toBe(0);
    const configured = JSON.parse(readFileSync(template(home), "utf8"));
    expect(Object.keys(configured.profiles)).toEqual(["__proto__"]);
    expect(Object.hasOwn(configured.profiles, "__proto__")).toBe(true);
    expect(configured.profiles.__proto__.api_key).toBe("sk-secret");
    expect(configured.default).toBe("__proto__");
  });

  it("BR-30: preserves other profiles and settings, and changes the default only with --default", () => {
    const home = tmp();
    const original = { ...structuredClone(goodConfig), route_agent_tool: false, profiles: { ...structuredClone(goodConfig.profiles), sub: { subscription: true } } };
    writeJson(template(home), original);
    expect(set(home, ["third", ...base, "--auth-header", "x-api-key"]).code).toBe(0);
    const added = JSON.parse(readFileSync(template(home), "utf8"));
    expect(added.default).toBe("cheap");
    expect(added.route_agent_tool).toBe(false);
    expect(added.profiles.cheap).toEqual(original.profiles.cheap);
    expect(added.profiles.sub).toEqual(original.profiles.sub);
    expect(added.profiles.third.auth_header).toBe("x-api-key");

    expect(set(home, ["third", ...base, "--default"]).code).toBe(0);
    expect(JSON.parse(readFileSync(template(home), "utf8")).default).toBe("third");
  });

  it("BR-30: updates a provider without dropping advanced fields, converts a subscription, and is idempotent", () => {
    const home = tmp();
    const original = structuredClone(goodConfig) as Record<string, any>;
    original.profiles.cheap.max_concurrent = 2;
    original.profiles.cheap.description = "keep this";
    writeJson(template(home), original);
    const args = ["cheap", "--base-url", "https://new.test", "--model", "new-model"];
    expect(set(home, args, "new-key\n").code).toBe(0);
    const first = readFileSync(template(home), "utf8");
    const updated = JSON.parse(first);
    expect(updated.profiles.cheap).toEqual({
      description: "keep this",
      max_concurrent: 2,
      base_url: "https://new.test",
      api_key: "new-key",
      model: "new-model",
    });
    expect(set(home, args, "new-key\n").code).toBe(0);
    expect(readFileSync(template(home), "utf8")).toBe(first);

    writeJson(template(home), { profiles: { sub: { subscription: true, description: "mine" } } });
    expect(set(home, ["sub", ...base]).code).toBe(0);
    expect(JSON.parse(readFileSync(template(home), "utf8")).profiles.sub).toEqual({
      description: "mine",
      base_url: "https://provider.test/anthropic",
      api_key: "sk-secret",
      model: "test-model",
    });
  });

  it("BR-30: bad arguments exit 2 without writing or changing the template", () => {
    for (const [args, message] of [
      [["main", "--base-url", "https://provider.test"], "--model"],
      [["main", ...base, "--auth-header", "weird"], "--auth-header"],
      [["", ...base], "profile name"],
      [["main", ...base, "--description", ""], "--description"],
      [["main", ...base, "--api-key", "not-accepted"], "unknown option --api-key"],
    ] as const) {
      const home = tmp();
      const r = set(home, [...args]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(message);
      expect(r.stderr).not.toContain("not-accepted");
      expect(existsSync(template(home))).toBe(false);
    }

    const home = tmp();
    writeJson(template(home), goodConfig);
    const before = readFileSync(template(home));
    expect(set(home, ["main", ...base, "--model", ""]).code).toBe(2);
    expect(readFileSync(template(home))).toEqual(before);
  });

  it("BR-30: an empty key exits 3 without creating a template", () => {
    const home = tmp();
    const r = set(home, ["main", ...base], "\n");
    expect(r.code).toBe(3);
    expect(r.stderr).toContain("API key");
    expect(existsSync(template(home))).toBe(false);
  });

  it("BR-30: invalid JSON and a remaining placeholder leave the original bytes untouched", () => {
    for (const content of ["{oops", JSON.stringify({ profiles: { main: { base_url: "FILL_ME", api_key: "FILL_ME", model: "FILL_ME" } } })]) {
      const home = tmp();
      writeJson(template(home), content);
      const r = set(home, ["other", ...base]);
      expect(r.code).toBe(3);
      expect(readFileSync(template(home), "utf8")).toBe(content);
    }
  });

  it("BR-30: replaces the init placeholder only when no unfilled provider remains", () => {
    const { root, home } = repo();
    expect(cli(["init"], { cwd: root, home }).code).toBe(3);
    expect(set(home, ["main", ...base]).code).toBe(0);
    const configured = readFileSync(template(home), "utf8");
    expect(configured).not.toContain("FILL_ME");
    expect(JSON.parse(configured).default).toBe("main");

    const other = repo();
    expect(cli(["init"], { cwd: other.root, home: other.home }).code).toBe(3);
    const before = readFileSync(template(other.home), "utf8");
    expect(set(other.home, ["other", ...base]).code).toBe(3);
    expect(readFileSync(template(other.home), "utf8")).toBe(before);
  });
});
