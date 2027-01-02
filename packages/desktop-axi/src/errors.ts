/** A failure that the agent can act on: what happened, and the command that helps. */
export class CommandError extends Error {
  readonly help?: string;
  readonly code: string;

  constructor(message: string, help?: string, code = "failed") {
    super(message);
    this.help = help;
    this.code = code;
  }
}
