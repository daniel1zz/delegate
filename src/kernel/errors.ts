// Exit codes are defined once here; BR-1 is the table they implement.
export const Exit = {
  ok: 0,
  refused: 1,
  usage: 2,
  config: 3,
  env: 4,
  conflict: 5,
  bug: 70,
} as const;

/** An expected failure: the CLI prints each line of the message after "delegate: " and exits with code. */
export class DelegateError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export function fail(code: number, message: string): never {
  throw new DelegateError(code, message);
}
