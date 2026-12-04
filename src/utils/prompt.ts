import { createInterface } from "node:readline";
import { Writable } from "node:stream";

/**
 * Ask several questions in the terminal, one after another, through a single
 * reader (so piped or typed-ahead answers line up). Questions marked hidden
 * don't echo what you type.
 */
export async function askAll(questions: Array<{ text: string; hidden?: boolean }>): Promise<string[]> {
  let muted = false;
  const output = new Writable({
    write(chunk: Buffer, _enc, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });
  const lines: string[] = [];
  const waiting: Array<(line: string) => void> = [];
  rl.on("line", (line) => {
    const next = waiting.shift();
    if (next) next(line);
    else lines.push(line);
  });
  let closed = false;
  rl.on("close", () => {
    closed = true;
    for (const w of waiting.splice(0)) w("");
  });
  const nextLine = () =>
    new Promise<string>((resolve) => {
      const queued = lines.shift();
      if (queued !== undefined) resolve(queued);
      else if (closed) resolve("");
      else waiting.push(resolve);
    });

  const answers: string[] = [];
  for (const q of questions) {
    muted = false;
    process.stdout.write(q.text);
    muted = q.hidden === true;
    answers.push((await nextLine()).trim());
    muted = false;
    if (q.hidden) process.stdout.write("\n");
  }
  rl.close();
  return answers;
}
