import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmp } from "../kernel/testkit.ts";

const ROOT = new URL("../..", import.meta.url).pathname;

function run(command: string[], cwd: string, home: string) {
  return Bun.spawnSync(command, {
    cwd,
    env: { PATH: process.env["PATH"]!, HOME: home, npm_config_cache: join(home, "npm-cache") },
    stdout: "pipe",
    stderr: "pipe",
  });
}

describe("npm package", () => {
  it("BR-29: pack ships only the Bun command and metadata, and install survives removing the npm prefix", () => {
    const home = tmp("npm-home-");
    const packed = tmp("npm-pack-");
    const pack = run(["npm", "pack", "--pack-destination", packed], ROOT, home);
    expect(pack.exitCode).toBe(0);
    const archives = readdirSync(packed).filter((name) => name.endsWith(".tgz"));
    expect(archives.length).toBe(1);
    const archive = join(packed, archives[0]!);

    const list = run(["tar", "-tzf", archive], packed, home);
    expect(list.exitCode).toBe(0);
    const files = list.stdout.toString().trim().split("\n").sort();
    expect(files).toEqual(["package/README.md", "package/dist/delegate", "package/package.json"]);

    const prefix = tmp("npm-prefix-");
    const install = run(["npm", "install", "--global", "--ignore-scripts", "--no-audit", "--no-fund", "--prefix", prefix, archive], home, home);
    expect(install.exitCode).toBe(0);
    const command = join(prefix, "bin/delegate");
    const help = run([command, "--help"], home, home);
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toContain("run");
    expect(readFileSync(join(prefix, "lib/node_modules/@danielzz/delegate/dist/delegate"), "utf8").startsWith("#!/usr/bin/env bun\n")).toBe(true);

    const skillInstall = run([command, "install"], home, home);
    expect(skillInstall.exitCode).toBe(0);
    const installed = join(home, ".claude/skills/delegate/bin/delegate");
    const first = readFileSync(installed, "utf8");
    rmSync(prefix, { recursive: true, force: true });
    const offlineHelp = run([installed, "--help"], home, home);
    expect(offlineHelp.exitCode).toBe(0);
    expect(offlineHelp.stdout.toString()).toContain("run");
    expect(run([installed, "install"], home, home).exitCode).toBe(0);
    expect(readFileSync(installed, "utf8")).toBe(first);
  }, 60_000);
});
