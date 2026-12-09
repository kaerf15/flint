import { readFile } from "node:fs/promises";
import { connectAgent } from "@flint/core/agent/client";
import { startHeadlessDaemon } from "./commands/daemon";
import type { Deps } from "./program";
import { run } from "./run";

async function readStdinStream(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

const deps: Deps = {
  connect: (agent) => connectAgent({ agent }),
  stdout: (t) => void process.stdout.write(t),
  stderr: (t) => void process.stderr.write(t),
  isTTY: process.stdout.isTTY === true,
  columns: process.stdout.columns ?? 100,
  now: () => new Date(),
  env: process.env,
  readFile: (p) => readFile(p, "utf8"),
  readStdin: readStdinStream,
  startDaemon: async () => { await startHeadlessDaemon({ env: process.env }); },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

run(process.argv.slice(2), deps).then((code) => { process.exitCode = code; });
