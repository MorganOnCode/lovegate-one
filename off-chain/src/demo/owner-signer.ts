import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

// The live demo's owner signer: it lets the hosted console run the owner's
// four commands (co-sign a queued refill, freeze, unfreeze, change a vault's
// limits) without a browser wallet. It never holds a key: each action runs
// the operator CLI as a child process, and the CLI reads the test owner key
// from off-chain/.env.local as it does on the command line. Demo only, for a
// test network: anyone who can reach it can act as the owner.
//
// The boundary is here, not in the console:
// - it listens on 127.0.0.1 only; the console's dev server relays /api/owner
//   to it, so it is reachable from elsewhere only where that server is;
// - it runs only the four commands below, with arguments it checked;
// - a POST must come from one of the console's own origins, so another page
//   the operator has open cannot make the browser call it;
// - one action runs at a time.

export type OwnerSignerOptions = {
  /** Runs `cli.ts <argv>` and reports each output line, then the exit code. */
  run: (argv: string[], line: (text: string) => void) => Promise<number>;
  /** The vault names in the deployment record, read on each request. */
  vaults: () => string[];
  /** Origins a POST is accepted from, e.g. http://100.116.155.128:5180. */
  origins: string[];
  /** Shown by GET /owner/info. */
  connection: string;
};

export type Job = {
  id: string;
  action: string;
  state: "running" | "done" | "failed";
  log: string[];
  startedAt: number;
  endedAt?: number;
};

const LOG_LINES = 200;
const PENDING_ID = /^[0-9a-f]{64}$/;
// ADA as people type it: up to 1,000 ADA, to the lovelace.
const ADA_TEXT = /^\d{1,4}(\.\d{1,6})?$/;
const MAX_ADA = 1000;
// Twelve or more lowercase words in a row is the shape of a recovery phrase.
// The CLI never prints one; a line of that shape is withheld all the same,
// since the job log is served to the page.
const PHRASE_SHAPE = /(\b[a-z]{3,8}\b[ ,]+){11,}\b[a-z]{3,8}\b/;

/** The CLI arguments for an owner action, or why it is refused. */
export function ownerCommand(
  method: string,
  path: string,
  body: unknown,
  vaults: string[],
): { argv: string[]; action: string } | { error: string; status: number } {
  if (method !== "POST") return { error: "owner actions are POST requests", status: 405 };
  if (path === "/owner/freeze") return { argv: ["freeze"], action: "freeze the fleet" };
  if (path === "/owner/unfreeze") return { argv: ["unfreeze"], action: "unfreeze the fleet" };
  const cosign = /^\/owner\/cosign\/([^/]+)$/.exec(path);
  if (cosign) {
    if (!PENDING_ID.test(cosign[1]!)) return { error: "a co-sign id is a transaction hash", status: 400 };
    return { argv: ["cosign", cosign[1]!], action: `co-sign refill ${cosign[1]!.slice(0, 8)}…` };
  }
  if (path === "/owner/limits") {
    const b = (body ?? {}) as { name?: unknown; budget?: unknown; cosign?: unknown };
    if (typeof b.name !== "string" || !vaults.includes(b.name)) return { error: "name must be a vault in the deployment record", status: 400 };
    if (typeof b.budget !== "string" || !ADA_TEXT.test(b.budget)) return { error: "budget must be ADA, e.g. 40 or 12.5", status: 400 };
    if (typeof b.cosign !== "string" || !ADA_TEXT.test(b.cosign)) return { error: "cosign must be ADA, e.g. 10", status: 400 };
    const budget = Number(b.budget);
    const cosignAbove = Number(b.cosign);
    if (budget <= 0 || budget > MAX_ADA) return { error: `budget must be above 0 and at most ${MAX_ADA} ADA`, status: 400 };
    if (cosignAbove > budget) return { error: "the co-sign amount cannot be above the budget", status: 400 };
    return { argv: ["vault-limits", b.name, b.budget, b.cosign], action: `change ${b.name}'s limits to ${b.budget} ADA, co-sign above ${b.cosign} ADA` };
  }
  return { error: "not an owner action", status: 404 };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 4096) throw new Error("body too large");
  }
  return text ? JSON.parse(text) : undefined;
}

export function createOwnerSigner(opts: OwnerSignerOptions): Server {
  const jobs = new Map<string, Job>();
  let running: Job | undefined;

  return createServer(async (req, res: ServerResponse) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const path = (req.url ?? "").split("?")[0]!;
    if (req.method === "GET" && path === "/owner/info") {
      return json(200, { connection: opts.connection, actions: ["cosign", "freeze", "unfreeze", "limits"], running: running?.id ?? null });
    }
    const jobRead = /^\/owner\/jobs\/([0-9a-f]{16})$/.exec(path);
    if (req.method === "GET" && jobRead) {
      const job = jobs.get(jobRead[1]!);
      return job ? json(200, job) : json(404, { error: "no such job" });
    }
    if (req.method === "POST" && !opts.origins.includes(String(req.headers.origin ?? ""))) {
      return json(403, { error: "owner actions are accepted only from the console's own page" });
    }
    let body: unknown;
    try {
      body = req.method === "POST" ? await readJson(req) : undefined;
    } catch {
      return json(400, { error: "the body must be a small JSON object" });
    }
    const cmd = ownerCommand(req.method ?? "", path, body, opts.vaults());
    if ("error" in cmd) return json(cmd.status, { error: cmd.error });
    if (running) return json(409, { error: `busy: ${running.action}`, job: running.id });

    const job: Job = { id: randomBytes(8).toString("hex"), action: cmd.action, state: "running", log: [], startedAt: Date.now() };
    jobs.set(job.id, job);
    running = job;
    const line = (text: string) => {
      job.log.push(PHRASE_SHAPE.test(text) ? "[line withheld]" : text);
      if (job.log.length > LOG_LINES) job.log.shift();
    };
    void opts
      .run(cmd.argv, line)
      .then((code) => {
        job.state = code === 0 ? "done" : "failed";
      })
      .catch((err) => {
        line(`could not run: ${(err as Error).message}`);
        job.state = "failed";
      })
      .finally(() => {
        job.endedAt = Date.now();
        running = undefined;
      });
    return json(202, job);
  });
}
