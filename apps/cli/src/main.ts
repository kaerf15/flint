import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { connectAgent } from "@flint/core/agent/client";
import { startHeadlessDaemon } from "./commands/daemon";
import type { Deps } from "./program";
import { run } from "./run";

async function readStdinStream(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function confirmPrompt(prompt: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(prompt);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

const deps: Deps = {
  connect: (agent) => connectAgent({ agent }),
  stdout: (t) => void process.stdout.write(t),
  stderr: (t) => void process.stderr.write(t),
  isTTY: process.stdin.isTTY === true && process.stdout.isTTY === true,
  columns: process.stdout.columns ?? 100,
  now: () => new Date(),
  env: process.env,
  readFile: (p) => readFile(p, "utf8"),
  readStdin: readStdinStream,
  confirm: confirmPrompt,
  startDaemon: async () => { await startHeadlessDaemon({ env: process.env }); },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

run(process.argv.slice(2), deps).then((code) => { process.exitCode = code; });
