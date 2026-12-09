import { CommanderError } from "commander";
import { AppNotRunningError } from "@flint/core/agent/client";
import { FlintError } from "@flint/core/types";
import { startHeadlessDaemon } from "./commands/daemon";
import { buildProgram, type Deps } from "./program";

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_NOT_RUNNING = 2;
export const EXIT_USAGE = 64;

function primaryCommand(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!;
    if (tok === "--as") { i++; continue; }
    if (tok.startsWith("-")) continue;
    return tok;
  }
  return undefined;
}

function wantsAutostart(argv: string[], env: Record<string, string | undefined>): boolean {
  if (primaryCommand(argv) === "daemon") return false;
  return argv.includes("--autostart") || env.FLINT_AUTOSTART === "1";
}

export async function run(argv: string[], deps: Deps): Promise<number> {
  const json = argv.includes("--json");
  const execute = async (): Promise<void> => {
    const program = buildProgram(deps, json);
    await program.parseAsync(argv, { from: "user" });
  };
  try {
    try {
      await execute();
      return EXIT_OK;
    } catch (e) {
      if (e instanceof AppNotRunningError && wantsAutostart(argv, deps.env)) {
        const start = deps.startDaemon ?? (() => startHeadlessDaemon({ env: deps.env, sleep: deps.sleep }));
        await start();
        await execute();
        return EXIT_OK;
      }
      throw e;
    }
  } catch (e) {
    if (e instanceof CommanderError) {
      if (e.exitCode === 0 || e.code === "commander.help" || e.code === "commander.helpDisplayed") return EXIT_OK;
      if (json) deps.stderr(`${JSON.stringify({ ok: false, error: { code: "usage", message: e.message.replace(/^error: /, "") } })}\n`);
      return EXIT_USAGE;
    }
    const message = e instanceof FlintError ? e.message : "Something went wrong. Try again.";
    const code = e instanceof FlintError ? e.code : "internal";
    deps.stderr(json ? `${JSON.stringify({ ok: false, error: { code, message } })}\n` : `${message}\n`);
    return e instanceof AppNotRunningError ? EXIT_NOT_RUNNING : EXIT_ERROR;
  }
}
