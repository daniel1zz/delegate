// Test preload (bunfig.toml): hooks registered here run once for the whole `bun test` process.
import { afterAll } from "bun:test";
import { removeTmp } from "./testkit.ts";

// reason: bun test does not fire process "exit", and a file-level afterAll in testkit would
// delete the shared base while later test files in the same process still need it.
afterAll(removeTmp);
