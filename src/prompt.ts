import * as readline from "readline";

const NO_ANSWER = "no answer: input ended before the prompt was answered";

/**
 * Ask a question on stderr and read the answer from stdin. Rejects when the
 * input ends without an answer (closed stdin, e.g. in a script or cron job),
 * so an unanswered prompt fails the command and is not mistaken for success.
 *
 * On a terminal a hidden prompt reads keys without echoing them. When stdin
 * is not a terminal (a pipe or a file) every prompt, hidden or not, takes the
 * next line of the input; see nextPipedLine.
 */
export function prompt(
  question: string,
  opts: { hidden?: boolean; default?: string } = {},
): Promise<string> {
  const hasDefault = !opts.hidden && opts.default !== undefined && opts.default !== "";
  const q = hasDefault ? `${question.replace(/:\s*$/, "")} [${opts.default}]: ` : question;
  const orDefault = (answer: string): string =>
    answer.trim() === "" && hasDefault ? opts.default! : answer;
  const stdin = process.stdin;

  if (!stdin.isTTY) {
    process.stderr.write(q);
    return nextPipedLine().then((line) => {
      process.stderr.write("\n");
      if (line === null) throw new Error(NO_ANSWER);
      return orDefault(line);
    });
  }

  // A terminal whose input has already ended cannot answer anything, and
  // would never signal the end a second time.
  if (stdin.readableEnded) return Promise.reject(new Error(NO_ANSWER));

  if (!opts.hidden) {
    return new Promise((resolve, reject) => {
      const rl = readline.createInterface({ input: stdin, output: process.stderr });
      let answered = false;
      rl.question(q, (answer) => {
        answered = true;
        rl.close();
        resolve(orDefault(answer));
      });
      // Ctrl+D, or the terminal going away, before a line was entered.
      rl.on("close", () => {
        if (answered) return;
        process.stderr.write("\n");
        reject(new Error(NO_ANSWER));
      });
    });
  }

  return new Promise((resolve, reject) => {
    const wasRaw = stdin.isRaw;
    process.stderr.write(question);
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const finish = (err: Error | null, result?: string) => {
      stdin.setRawMode(wasRaw);
      stdin.pause();
      stdin.removeListener("data", onData);
      stdin.removeListener("end", onEnd);
      process.stderr.write("\n");
      if (err) reject(err);
      else resolve(result ?? "");
    };
    const onEnd = () => {
      if (value.length > 0) finish(null, value);
      else finish(new Error(NO_ANSWER));
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        const code = ch.charCodeAt(0);
        if (ch === "\n" || ch === "\r" || code === 4) {
          return finish(null, value);
        }
        if (code === 3) {
          finish(new Error("Aborted"));
          process.exit(130);
          return;
        }
        if (code === 127 || code === 8) {
          value = value.slice(0, -1);
        } else if (code >= 32) {
          value += ch;
        }
      }
    };
    stdin.on("data", onData);
    stdin.once("end", onEnd);
  });
}

interface PipedInput {
  /** Complete lines not yet handed to a prompt. */
  lines: string[];
  /** Text after the last newline seen so far. */
  partial: string;
  ended: boolean;
  /** Set while a prompt is waiting for a line. */
  wake: (() => void) | null;
}

let piped: PipedInput | undefined;

/**
 * The next line of non-terminal input, or null once the input has ended.
 *
 * All prompts of one run share this reader. Separate readers on the same
 * stream lose input to each other (the first swallows lines meant for the
 * second) and cannot tell that the stream has already ended: a later prompt
 * then waited for an end that had already happened, and the process exited 0
 * without doing anything.
 */
function nextPipedLine(): Promise<string | null> {
  const stdin = process.stdin;
  if (!piped) {
    const created: PipedInput = { lines: [], partial: "", ended: false, wake: null };
    piped = created;
    stdin.setEncoding("utf8");
    stdin.on("data", (chunk: string) => {
      const parts = (created.partial + chunk).split("\n");
      created.partial = parts.pop() ?? "";
      for (const line of parts) created.lines.push(line.replace(/\r$/, ""));
      created.wake?.();
    });
    stdin.on("end", () => {
      // A last line without a trailing newline still counts as a line.
      if (created.partial.length > 0) created.lines.push(created.partial.replace(/\r$/, ""));
      created.partial = "";
      created.ended = true;
      created.wake?.();
    });
  }
  const state = piped;
  return new Promise((resolve) => {
    const take = (): boolean => {
      const line = state.lines.shift();
      if (line !== undefined) resolve(line);
      else if (state.ended) resolve(null);
      else return false;
      // Until the next prompt, stdin must not keep the process alive: a parent
      // that leaves its end of the pipe open would otherwise make the command
      // hang after its work is done. pause() alone is not enough, because the
      // stream reads ahead again; unref() is. (A file on stdin has no unref.)
      state.wake = null;
      stdin.pause();
      if (typeof stdin.unref === "function") stdin.unref();
      return true;
    };
    if (take()) return;
    state.wake = () => void take();
    if (typeof stdin.ref === "function") stdin.ref();
    stdin.resume();
  });
}
