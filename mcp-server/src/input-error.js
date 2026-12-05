// A fault in what the caller sent. Its message goes back to the assistant as
// the tool's answer, so it says what to do instead.
//
// It has a file of its own so that the server's process can name it without
// loading the Markdown library, which only the work process loads (see work.js).
export class InputError extends Error {
  constructor(message, extra) { super(message); this.extra = extra; }
}
