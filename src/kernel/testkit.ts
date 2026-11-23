// Test helpers: drive the real CLI entry point in throwaway directories.
// Never touches the real ~/.claude: every run gets HOME set to a temporary directory.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const MAIN = new URL("../caller-contract/main.ts", import.meta.url).pathname;

// reason: bun reads every ancestor directory of its cwd at startup, so spawning the CLI
// inside a crowded $TMPDIR (seen: 269k entries on macOS) costs ~300ms per run and made
// BR-4's loop exceed the 5s test timeout. /tmp stays small; one base per test process,
// removed after the whole run, keeps runs from piling up. realpath: macOS /tmp → /private/tmp, git prints real paths.
const BASE = mkdtempSync(join(realpathSync("/tmp"), "delegate-test-"));
/** Removes every directory tmp() made; called once by the test preload (src/kernel/test-setup.ts). */
export function removeTmp(): void {
  rmSync(BASE, { recursive: true, force: true });
}

export function tmp(prefix = "t-"): string {
  return mkdtempSync(join(BASE, prefix));
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd: string;
  home: string;
  env?: Record<string, string>;
  stdin?: string;
}

function baseEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of ["PATH", "TMPDIR", "LANG", "USER"]) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  return {
    ...env,
    HOME: home,
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    GIT_CONFIG_NOSYSTEM: "1",
  };
}

export function cli(args: string[], opts: RunOptions): RunResult {
  const r = Bun.spawnSync([process.execPath, MAIN, ...args], {
    cwd: opts.cwd,
    env: { ...baseEnv(opts.home), ...opts.env },
    stdin: opts.stdin === undefined ? "ignore" : Buffer.from(opts.stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: r.exitCode ?? -1, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

/** Starts a `delegate` command without waiting for it, so a test can drive several at once. */
export function startCli(args: string[], opts: RunOptions) {
  const proc = Bun.spawn([process.execPath, MAIN, ...args], {
    cwd: opts.cwd,
    env: { ...baseEnv(opts.home), ...opts.env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const done = (async (): Promise<RunResult> => {
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, stdout, stderr };
  })();
  return { proc, done };
}

/** Waits until cond() holds, polling; throws with what was awaited when it does not hold within ms. */
export async function waitFor(cond: () => boolean, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

export function sh(cwd: string, cmd: string[], home: string): string {
  const r = Bun.spawnSync(cmd, { cwd, env: baseEnv(home), stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

/** A fresh git repository with one commit, plus a HOME directory next to it. */
export function repo(): { root: string; home: string } {
  const base = tmp();
  const root = join(base, "project");
  const home = join(base, "home");
  mkdirSync(root);
  mkdirSync(home);
  sh(root, ["git", "init", "-q", "-b", "main"], home);
  sh(root, ["git", "commit", "-q", "--allow-empty", "-m", "init"], home);
  return { root, home };
}

export const CONFIG_REL = ".claude/delegate.local.json";

export const goodConfig = {
  default: "cheap",
  profiles: {
    cheap: { base_url: "http://127.0.0.1:1/cheap", api_key: "sk-cheap-SECRET", model: "small-model" },
    strong: {
      base_url: "http://127.0.0.1:1/strong",
      api_key: "sk-strong-SECRET",
      auth_header: "x-api-key",
      model: "big-model",
    },
  },
};

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

/** Writes the project config and ignores it through .gitignore. */
export function configure(root: string, home: string, config: unknown = goodConfig): void {
  writeJson(join(root, CONFIG_REL), config);
  writeFileSync(join(root, ".gitignore"), `/${CONFIG_REL}\n`);
  sh(root, ["git", "add", ".gitignore"], home);
  sh(root, ["git", "commit", "-q", "-m", "ignore config"], home);
}

export interface WorkerRecord {
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  settingsPath: string | null;
  settings: { env: Record<string, string> } | null;
  settingsMode: string | null;
  stdin: string;
}

/**
 * A stand-in for the `claude` binary: records what it was started with into a JSON file,
 * prints FAKE_CLAUDE_STDOUT (default {"result":"ok"}) and exits with FAKE_CLAUDE_EXIT, or kills
 * itself with FAKE_CLAUDE_SIGNAL. With FAKE_CLAUDE_WAIT it waits until signalled and records the
 * signal's name (see signalled()) or for 60 s, whichever comes first. With FAKE_CLAUDE_RELEASE it
 * stays alive until that file exists (so a test decides when each worker ends), then exits with
 * FAKE_CLAUDE_EXIT. Every invocation also gets its own record under runs/ and a marker under
 * alive/ while it runs. No model request is ever sent.
 */
export function fakeClaude(): {
  path: string;
  read(): WorkerRecord;
  called(): boolean;
  signalled(): string | null;
  pid(): number | null;
  runs(): WorkerRecord[];
  count(): number;
  alive(): number;
} {
  const dir = tmp("fake-claude-");
  const log = join(dir, "record.json");
  const runsDir = `${log}.runs`;
  const aliveDir = `${log}.alive`;
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const script = join(bin, "claude");
  writeFileSync(
    script,
    `#!${process.execPath}
const fs = require("node:fs");
const LOG = ${JSON.stringify(log)};
const argv = process.argv.slice(2);
const i = argv.indexOf("--settings");
const settingsPath = i >= 0 ? argv[i + 1] : null;
const record = {
  argv, env: process.env, cwd: process.cwd(), settingsPath,
  settings: settingsPath ? JSON.parse(fs.readFileSync(settingsPath, "utf8")) : null,
  settingsMode: settingsPath ? (fs.statSync(settingsPath).mode & 0o777).toString(8) : null,
  stdin: fs.readFileSync(0, "utf8"),
};
const writeAtomic = (path, text) => {
  fs.writeFileSync(path + "." + process.pid + ".tmp", text);
  fs.renameSync(path + "." + process.pid + ".tmp", path);
};
fs.writeFileSync(LOG + ".pid", String(process.pid));
writeAtomic(LOG, JSON.stringify(record));
fs.mkdirSync(LOG + ".runs", { recursive: true });
writeAtomic(LOG + ".runs/" + process.pid + ".json", JSON.stringify(record));
fs.mkdirSync(LOG + ".alive", { recursive: true });
const aliveMarker = LOG + ".alive/" + process.pid;
fs.writeFileSync(aliveMarker, "");
process.on("exit", () => { try { fs.rmSync(aliveMarker, { force: true }); } catch {} });
const finish = () => {
  process.stdout.write(process.env.FAKE_CLAUDE_STDOUT ?? '{"result":"ok"}');
  process.exit(Number(process.env.FAKE_CLAUDE_EXIT ?? 0));
};
const watchSignals = () => {
  for (const [sig, n] of [["SIGINT", 2], ["SIGTERM", 15], ["SIGHUP", 1], ["SIGQUIT", 3]]) {
    process.on(sig, () => { fs.writeFileSync(LOG + ".signal", sig); process.exit(128 + n); });
  }
};
if (process.env.FAKE_CLAUDE_RELEASE) {
  // reason: a test runner killed with SIGKILL cannot kill this process, so it ends itself (exit 99) after at most 60 s
  setTimeout(() => process.exit(99), 60000);
  watchSignals();
  const t = setInterval(() => {
    if (fs.existsSync(process.env.FAKE_CLAUDE_RELEASE)) { clearInterval(t); finish(); }
  }, 20);
} else if (process.env.FAKE_CLAUDE_WAIT) {
  setTimeout(() => process.exit(99), 60000);
  watchSignals();
  setInterval(() => {}, 1000);
} else {
if (process.env.FAKE_CLAUDE_TRANSCRIPT_DIR) {
  // reason: BR-21, like Claude Code, append this run's messages to <dir>/<session id>.jsonl
  const si = Math.max(argv.indexOf("--resume"), argv.indexOf("--session-id"));
  fs.mkdirSync(process.env.FAKE_CLAUDE_TRANSCRIPT_DIR, { recursive: true });
  fs.appendFileSync(process.env.FAKE_CLAUDE_TRANSCRIPT_DIR + "/" + argv[si + 1] + ".jsonl", process.env.FAKE_CLAUDE_TRANSCRIPT ?? "");
}
if (process.env.FAKE_CLAUDE_SIGNAL) process.kill(process.pid, process.env.FAKE_CLAUDE_SIGNAL);
finish();
}
`,
    { mode: 0o755 },
  );
  const runs = () =>
    existsSync(runsDir)
      ? readdirSync(runsDir)
          .filter((f) => f.endsWith(".json"))
          .map((f) => JSON.parse(readFileSync(join(runsDir, f), "utf8")) as WorkerRecord)
      : [];
  const alive = () => {
    if (!existsSync(aliveDir)) return 0;
    let n = 0;
    for (const f of readdirSync(aliveDir)) {
      const pid = Number(f);
      try {
        process.kill(pid, 0);
        n++;
      } catch {
        // reason: the marker survives a SIGKILL of the fake; a pid that is gone is not running.
        rmSync(join(aliveDir, f), { force: true });
      }
    }
    return n;
  };
  return {
    path: `${bin}:${process.env["PATH"] ?? ""}`,
    read: () => JSON.parse(readFileSync(log, "utf8")) as WorkerRecord,
    called: () => existsSync(log),
    signalled: () => (existsSync(`${log}.signal`) ? readFileSync(`${log}.signal`, "utf8") : null),
    pid: () => (existsSync(`${log}.pid`) ? Number(readFileSync(`${log}.pid`, "utf8")) : null),
    runs,
    count: () => runs().length,
    alive,
  };
}

/** SIGKILL for a process a test started and must not leave behind; a process that is already gone is fine. */
export function killQuietly(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
}
