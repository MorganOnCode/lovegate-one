import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

// The CLI and its TypeScript loader by absolute path: the command runs in
// whatever folder the signer was started from and still finds both.
const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

/**
 * The environment of every command the owner signer runs: pinned to the
 * connection the signer checked, and without any wallet key the signer's own
 * environment may hold, so each command reads only the owner's key file.
 */
export function ownerChildEnv(connection: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, CARDANO_INIT_EXPECT_CONNECTION: connection };
  for (const k of ["OWNER_MNEMONIC", "PROTOCOL_MNEMONIC", "SELLER_MNEMONIC", "AGENT_MNEMONIC"]) delete env[k];
  return env;
}

/**
 * Runs one owner action as its own CLI process, pinned to the fleet (and vault)
 * its press was checked for, and resolves with the exit code. `cwd` is the folder the
 * command reads its records from relative to (off-chain/ when hosted).
 */
export function ownerCliRunner(childEnv: NodeJS.ProcessEnv, cwd?: string) {
  return (argv: string[], line: (text: string) => void, target: { fleet: string; vault: string | null }): Promise<number> =>
    new Promise((resolve, reject) => {
      // The arguments are checked words, passed as a list: no shell reads them.
      // The command reads only the fleet this press was checked for
      // (loadDeployment), and for a vault's own action only that vault (cli.ts).
      const env = { ...childEnv, CARDANO_INIT_EXPECT_FLEET: target.fleet, CARDANO_INIT_EXPECT_VAULT: target.vault ?? "" };
      const child = spawn(process.execPath, ["--import", TSX, CLI, ...argv], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
      createInterface({ input: child.stdout }).on("line", line);
      createInterface({ input: child.stderr }).on("line", line);
      child.on("error", reject);
      child.on("close", (code) => resolve(code ?? 1));
    });
}
