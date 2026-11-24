import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

export interface Output {
  out(line: string): void;
  err(line: string): void;
}

export const processOutput: Output = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

/** Reads one secret line; terminal echo goes into a sink instead of the user's screen (BR-30). */
export async function readSecret(): Promise<string> {
  let visible = true;
  const output = new Writable({
    write(chunk, _encoding, callback) {
      if (visible) process.stderr.write(chunk);
      callback();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY === true });
  const pending = rl.question("API key: ");
  visible = false;
  try {
    const secret = await pending;
    process.stderr.write("\n");
    return secret;
  } finally {
    visible = true;
    rl.close();
  }
}
