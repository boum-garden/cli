import * as readline from "readline";

const NO_ANSWER = "no answer: input ended before the prompt was answered";

/**
 * Ask a question on stderr and read the answer from stdin. Rejects when the
 * input ends without an answer (closed stdin, e.g. in a script or cron job),
 * so an unanswered prompt fails the command and is not mistaken for success.
 */
export function prompt(
  question: string,
  opts: { hidden?: boolean; default?: string } = {},
): Promise<string> {
  if (!opts.hidden) {
    const hasDefault = opts.default !== undefined && opts.default !== "";
    const q = hasDefault ? `${question.replace(/:\s*$/, "")} [${opts.default}]: ` : question;
    return new Promise((resolve, reject) => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
      let answered = false;
      const settle = (answer: string) => {
        if (answered) return;
        answered = true;
        rl.close();
        resolve(answer.trim() === "" && hasDefault ? opts.default! : answer);
      };
      rl.question(q, settle);
      // A last line without a trailing newline (`printf y | boum …`) arrives
      // as a 'line' event when the input ends, not through question().
      rl.on("line", settle);
      rl.on("close", () => {
        if (answered) return;
        process.stderr.write("\n");
        reject(new Error(NO_ANSWER));
      });
    });
  }
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const isTTY = Boolean(stdin.isTTY);
    const wasRaw = isTTY ? stdin.isRaw : false;
    process.stderr.write(question);
    let value = "";
    if (isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const finish = (err: Error | null, result?: string) => {
      if (isTTY) stdin.setRawMode(wasRaw);
      stdin.pause();
      stdin.removeListener("data", onData);
      stdin.removeListener("end", onEnd);
      process.stderr.write("\n");
      if (err) reject(err);
      else resolve(result ?? "");
    };
    // Input ended without a newline: use what was piped in, or fail if nothing was.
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
