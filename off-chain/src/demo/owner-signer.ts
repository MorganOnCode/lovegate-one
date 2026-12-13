import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { journalLine } from "./live-round.js";
import { confirmedThrough, failureOf, receiptOf, stoppedBeforeSigning } from "./owner-receipt.js";

// The live demo's owner signer: it lets the hosted console run the owner's
// five commands (co-sign a queued refill, freeze, unfreeze, change a vault's
// limits, add 50 test ADA to a vault) and decline a queued refill without a
// browser wallet. It never holds a key: each action runs
// the operator CLI as a child process, and the CLI reads the test owner key
// from its .env.local as it does on the command line. Demo only, for public
// preprod: anyone who can reach it can act as the owner.
//
// The boundary is here, not in the console:
// - it listens on 127.0.0.1 only; the console's dev server relays /api/owner
//   to it, so it is reachable from elsewhere only where that server is;
// - it runs only the five commands below, with arguments it checked, and
//   a decline only removes a queue file it names by transaction hash;
// - a POST must come from one of the console's own origins, so another page
//   the operator has open cannot make the browser call it;
// - one action runs at a time;
// - what it sends back is a receipt it composed (stages, transaction hashes,
//   a category of failure), never the command's own output.

export { failureOf, receiptOf };

/** A vault in the record: `id` is its identity as a press names it (vaultIdentity). */
export type VaultInfo = { name: string; ada: boolean; id: string };

/** What a press was made for: the fleet the page showed and, for a vault's own action, that vault. */
export type Target = { fleet: string; vault: string | null };

export type OwnerSignerOptions = {
  /**
   * Runs `cli.ts <argv>` and reports each output line, then the exit code.
   * `target` is the fleet, and for a vault's own action the vault, the press
   * was made for: the command checks every record it reads against them.
   */
  run: (argv: string[], line: (text: string) => void, target: Target) => Promise<number>;
  /** The vaults in the deployment record, read when a limits change asks. */
  vaults: () => VaultInfo[];
  /** The deployment this signer acts on, for the page to compare with its own. */
  fleet: () => string | null;
  /** Origins a POST is accepted from, e.g. http://100.116.155.128:5180. */
  origins: string[];
  /** Shown by GET /owner/info. */
  connection: string;
  /**
   * Removes a queued refill's file from the record of fleet `fleet` only;
   * false when no such request waits, "other-fleet" when the record now
   * holds another fleet (nothing is removed). `how` says why, for the
   * service log: declined by the owner, or cleared after its co-sign was
   * already on chain.
   */
  decline: (id: string, how: "declined" | "cleared", fleet: string) => boolean | "other-fleet";
  /** The one vault "Add 50 test ADA" funds: the live agent's. Null: no deposits. */
  depositVault: string | null;
  /** Whether an unexpired refill request for this vault waits for the owner. */
  waiting: (vault: string) => boolean;
  /** Whether a refill request's file is still in the queue. */
  queued: (id: string) => boolean;
  /** Whether the deployment record lists this transaction. */
  recorded: (txHash: string) => boolean;
  /**
   * Where the owner step not yet settled in the server's files is kept,
   * across restarts. `get` throws when the file is there but cannot be read.
   */
  unreconciled: { get(): Unreconciled | null; set(u: Unreconciled | null): void };
  /** Whether the chain shows a transaction: landed, failed (its scripts failed), or absent; throws when it cannot be read. */
  onChain: (txHash: string) => Promise<"landed" | "failed" | "absent">;
};

/**
 * An owner co-sign or limits change the server's own files have not taken
 * in. It is written before the command runs (confirmed false), with the
 * transaction's hash as soon as it is signed, and marked confirmed once the
 * chain shows it: a limits change missing from the deployment record, or a
 * co-signed request whose queue file is still there. Until the chain and the
 * files agree, the record's limits and the queue may say what is no longer
 * so, and every action that relies on them is refused. A step that cannot
 * be read at all is kind "unreadable", and refuses them too.
 */
// signed: true once the command said it signed, so it may have been sent;
// false before that, when nothing was sent; absent in a step kept before the
// field existed, whose stage is unknown.
export type Unreconciled =
  | { fleet: string | null; kind: "limits" | "cosign"; vault: string | null; hash: string | null; confirmed: boolean; signed?: boolean }
  | { fleet: null; kind: "unreadable"; vault: null; hash: null; confirmed: false };

const UNREADABLE: Unreconciled = { fleet: null, kind: "unreadable", vault: null, hash: null, confirmed: false };

/** Where the owner signer keeps its unreconciled step, beside the live agent, which reads it too. */
export const UNRECONCILED_FILE = ".owner-unreconciled.json";

/**
 * The kept step in `file`, or null when there is none; it throws when the
 * file is there but cannot be read. A step kept before steps had a confirmed
 * field was kept only once confirmed.
 */
export function readUnreconciled(file: string): Unreconciled | null {
  if (!existsSync(file)) return null;
  const u = JSON.parse(readFileSync(file, "utf8")) as Extract<Unreconciled, { kind: "limits" | "cosign" }>;
  if (u === null || typeof u !== "object" || (u.kind !== "limits" && u.kind !== "cosign")) throw new Error("the kept owner step is not one");
  const { signed, ...rest } = u;
  return { ...rest, confirmed: u.confirmed !== false, ...(typeof signed === "boolean" ? { signed } : {}) };
}

export type Job = {
  id: string;
  /** The page's own id for the POST that started it, to find it again when that answer was lost. */
  request?: string;
  action: string;
  /** The fleet the press was checked for and the command ran on. */
  fleet: string;
  /** For a vault's own action, the vault it was made for (vaultIdentity); otherwise null. */
  vault: string | null;
  state: "running" | "done" | "failed";
  /** Receipt lines: stages and transaction hashes, never raw output. */
  log: string[];
  startedAt: number;
  endedAt?: number;
};

const KEEP_JOBS = 20;
const PENDING_ID = /^[0-9a-f]{64}$/;
// ADA as people type it: up to 1,000 ADA, to the lovelace.
const ADA_TEXT = /^\d{1,4}(\.\d{1,6})?$/;
const MAX_ADA = 1000;
/** What "Add 50 test ADA" deposits: fixed here, so no page can choose another amount. */
export const DEPOSIT_ADA = "50";

/** The CLI arguments for an owner action, or why it is refused. */
export function ownerCommand(
  method: string,
  path: string,
  body: unknown,
  vaults: () => VaultInfo[],
  depositVault: string | null = null,
  waiting: (vault: string) => boolean = () => false,
): { argv: string[]; action: string } | { error: string; status: number } {
  // A deposit or a limits change spends the vault output a waiting refill
  // request was built on, which could then never be co-signed.
  const busyWith = (name: string) =>
    waiting(name) ? { error: `a refill request for ${name} waits for you: approve or decline it first, as this change would void it`, status: 409 } : null;
  if (method !== "POST") return { error: "owner actions are POST requests", status: 405 };
  if (path === "/owner/freeze") return { argv: ["freeze"], action: "freeze the fleet" };
  if (path === "/owner/unfreeze") return { argv: ["unfreeze"], action: "unfreeze the fleet" };
  const cosign = /^\/owner\/cosign\/([^/]+)$/.exec(path);
  if (cosign) {
    if (!PENDING_ID.test(cosign[1]!)) return { error: "a co-sign id is a transaction hash", status: 400 };
    return { argv: ["cosign", cosign[1]!], action: `co-sign refill ${cosign[1]!.slice(0, 8)}…` };
  }
  if (path === "/owner/deposit") {
    const b = (body ?? {}) as { name?: unknown };
    if (typeof body !== "object" || body === null || Object.keys(body).some((k) => k !== "name")) return { error: "a deposit names its vault and nothing else", status: 400 };
    if (depositVault === null || b.name !== depositVault) return { error: `this demo adds test ADA to ${depositVault ?? "no vault"} only`, status: 400 };
    let known: VaultInfo[];
    try {
      known = vaults();
    } catch {
      return { error: "the deployment record cannot be read", status: 503 };
    }
    const vault = typeof b.name === "string" ? known.find((v) => v.name === b.name) : undefined;
    if (!vault) return { error: "name must be a vault in the deployment record", status: 400 };
    if (!vault.ada) return { error: "the console adds test ADA to ADA vaults only", status: 400 };
    const busy = busyWith(vault.name);
    if (busy) return busy;
    return { argv: ["deposit", vault.name, DEPOSIT_ADA], action: `add ${DEPOSIT_ADA} test ADA to ${vault.name}'s vault` };
  }
  if (path === "/owner/limits") {
    const b = (body ?? {}) as { name?: unknown; budget?: unknown; cosign?: unknown };
    let known: VaultInfo[];
    try {
      known = vaults();
    } catch {
      return { error: "the deployment record cannot be read", status: 503 };
    }
    const vault = typeof b.name === "string" ? known.find((v) => v.name === b.name) : undefined;
    if (!vault) return { error: "name must be a vault in the deployment record", status: 400 };
    if (!vault.ada) return { error: "the console changes the limits of ADA vaults only", status: 400 };
    if (typeof b.budget !== "string" || !ADA_TEXT.test(b.budget)) return { error: "budget must be ADA, e.g. 40 or 12.5", status: 400 };
    if (typeof b.cosign !== "string" || !ADA_TEXT.test(b.cosign)) return { error: "cosign must be ADA, e.g. 10", status: 400 };
    const budget = Number(b.budget);
    const cosignAbove = Number(b.cosign);
    if (budget <= 0 || budget > MAX_ADA) return { error: `budget must be above 0 and at most ${MAX_ADA} ADA`, status: 400 };
    if (cosignAbove > budget) return { error: "the co-sign amount cannot be above the budget", status: 400 };
    const busy = busyWith(vault.name);
    if (busy) return busy;
    return { argv: ["vault-limits", vault.name, b.budget, b.cosign], action: `change ${vault.name}'s limits to ${b.budget} ADA, co-sign above ${b.cosign} ADA` };
  }
  return { error: "not an owner action", status: 404 };
}

/** An owner operation exactly: its path and its body with keys in order. */
function operationOf(path: string, body: unknown): string {
  const canonical = body !== null && typeof body === "object" && !Array.isArray(body) ? Object.fromEntries(Object.entries(body).sort(([a], [b]) => (a < b ? -1 : 1))) : body;
  return `${path} ${JSON.stringify(canonical ?? null)}`;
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
  // Each retained job's exact operation, for matching a press delivered again.
  const ops = new Map<string, string>();
  let running: Job | undefined;
  /** The job started last, which a page must have read to start another. */
  let latest: Job | undefined;
  /**
   * A job that failed in a way that may follow a submit. No other press runs
   * until a page showing the fleet it ran for acknowledges it, once its
   * operator has read that fleet's chain.
   */
  let unresolved: Job | undefined;

  // The kept step, also held here and read first: every change goes through
  // here, so it is never older than the file, and when the file cannot be
  // written the guard still stands for as long as this process runs.
  let memo: Unreconciled | null = null;
  // Counts every change to the kept step: a settling begun before a change
  // makes none of its own.
  let generation = 0;
  const keep = (u: Unreconciled | null) => {
    memo = u;
    generation++;
    try {
      opts.unreconciled.set(u);
    } catch (err) {
      console.error(journalLine(`keeping the owner step`, err));
    }
  };

  /**
   * The owner step still unsettled, or null once the chain and the files
   * agree (which clears it). Anything that cannot be read keeps it: a kept
   * file that is unreadable, a chain lookup, or a queue or record check that
   * fails. While its own command runs, the command settles it.
   */
  let settling: Promise<unknown> = Promise.resolve();
  const unreconciled = (): Promise<Unreconciled | null> => {
    const next = settling.then(settleKept);
    settling = next.catch(() => {});
    return next;
  };
  const settleKept = async (): Promise<Unreconciled | null> => {
    let u: Unreconciled | null;
    try {
      u = memo ?? opts.unreconciled.get();
    } catch (err) {
      console.error(journalLine(`reading the kept owner step`, err));
      return UNREADABLE;
    }
    if (!u || u.kind === "unreadable" || running) return u;
    const seenAt = generation;
    try {
      const fleet = opts.fleet();
      if (fleet === null) return u;
      // A step kept for a fleet the record no longer holds is still out on
      // the chain: it stays until the chain settles it, and only this
      // fleet's files can say its bookkeeping is done.
      const same = u.fleet === null || u.fleet === fleet;
      if (!u.confirmed) {
        // Sent or not, nothing tells: kept until someone checks the vault.
        if (u.hash === null) return u;
        // A co-sign's request left the queue: the agent removed it once it
        // expired by the chain's time, when it can no longer land, or the
        // command removed it once it landed.
        if (!same || u.kind === "limits" || opts.queued(u.hash)) {
          const seen = await opts.onChain(u.hash);
          // A job started, or the step changed, while the chain was read.
          if (seenAt !== generation || running) return memo ?? u;
          if (seen === "absent") return u;
          if (seen === "landed") {
            u = { ...u, confirmed: true };
            keep(u);
          }
        }
      }
      // A confirmed step's bookkeeping is owed to the record of its own
      // fleet: it stays while another fleet is shown, and settles only once
      // that fleet's record or queue agrees. The record is read again after
      // the chain lookup above, and once more after the queue or record
      // check: one replaced or gone meanwhile settles nothing.
      if (u.confirmed) {
        const now = opts.fleet();
        if (now === null || (u.fleet !== null && u.fleet !== now)) return u;
        if (!(u.kind === "limits" ? opts.recorded(u.hash!) : !opts.queued(u.hash!))) return u;
        if (opts.fleet() !== now) return u;
      }
    } catch (err) {
      console.error(journalLine(`settling the kept owner step ${u.hash ?? ""}`, err));
      return u;
    }
    keep(null);
    return null;
  };

  /**
   * Why a new owner write may not start now, or null. An action of unknown
   * outcome holds every other press until a page showing its fleet
   * acknowledges it (POST /owner/acknowledge), except the emergency freeze
   * (`freeze`): stopping the fleet's spending is never held back by not
   * knowing how an earlier step ended. And the page names the latest job it
   * read here ("none" before any): a press made before another it has not
   * seen runs nothing, so of two presses made on the same reading, from two
   * tabs or two browsers, only the first runs.
   */
  const admission = (req: IncomingMessage, freeze: boolean): { error: string; unresolved?: string } | null => {
    if (unresolved && !freeze) {
      return {
        error: `the outcome of "${unresolved.action}" (job ${unresolved.id}) is not known yet: check the fleet, the queue and the vault on chain and confirm it on the page before acting again`,
        unresolved: unresolved.id,
      };
    }
    if (req.headers["x-owner-after"] !== (latest?.id ?? "none")) {
      return { error: "another owner action started since this page last read the signer; refresh the page and check it before acting" };
    }
    return null;
  };

  return createServer(async (req, res: ServerResponse) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      const path = (req.url ?? "").split("?")[0]!;
      if (req.method === "GET" && path === "/owner/info") {
        // The running job, the deployment and the kept step are read
        // together, after any chain lookup settling the step: never a job
        // state from before it.
        const kept = await unreconciled();
        let fleet: string | null = null;
        try {
          fleet = opts.fleet();
        } catch {
          fleet = null;
        }
        return json(200, {
          connection: opts.connection,
          fleet,
          actions: ["cosign", "freeze", "unfreeze", "limits", "deposit", "decline"],
          depositVault: opts.depositVault,
          running: running?.id ?? null,
          latest: latest?.id ?? null,
          unresolved: unresolved?.id ?? null,
          unresolvedFleet: unresolved?.fleet ?? null,
          unreconciled: kept,
        });
      }
      const jobRead = /^\/owner\/jobs\/([0-9a-f]{16})$/.exec(path);
      if (req.method === "GET" && jobRead) {
        const job = jobs.get(jobRead[1]!);
        return job ? json(200, job) : json(404, { error: "no such job" });
      }
      const byRequest = /^\/owner\/requests\/([0-9a-f]{16})$/.exec(path);
      if (req.method === "GET" && byRequest) {
        const job = [...jobs.values()].find((j) => j.request === byRequest[1]);
        return job ? json(200, job) : json(404, { error: "no retained record of this request" });
      }
      if (req.method === "POST" && !opts.origins.includes(String(req.headers.origin ?? ""))) {
        return json(403, { error: "owner actions are accepted only from the console's own page" });
      }
      const ack = /^\/owner\/acknowledge\/([0-9a-f]{16})$/.exec(path);
      if (req.method === "POST" && ack) {
        if (unresolved?.id !== ack[1]) return json(404, { error: "no action of unknown outcome has that job id" });
        if (req.headers["x-owner-fleet"] !== unresolved.fleet) {
          return json(409, { error: `job ${unresolved.id} ran for another fleet than the page shows; check that fleet's chain from a page showing it`, unresolved: unresolved.id });
        }
        unresolved = undefined;
        return json(200, { acknowledged: ack[1] });
      }
      let body: unknown;
      try {
        body = req.method === "POST" ? await readJson(req) : undefined;
      } catch {
        return json(400, { error: "the body must be a small JSON object" });
      }
      // A press delivered again (a retried POST, a replayed request) gets the
      // job it already started, never a second signature. It is matched on
      // the exact operation (path, with a co-sign's full request hash, and
      // body) and the target it named (fleet, and vault for a vault's own
      // action), before any admission check, whose answers may have changed
      // since the first delivery: only an exact match returns without one.
      // The match lasts as long as the job is retained: the latest KEEP_JOBS
      // jobs, until the signer restarts; after that the id is unknown, as GET
      // /owner/requests says.
      const requestId = String(req.headers["x-owner-request"] ?? "");
      const op = `${operationOf(path, body)} for ${String(req.headers["x-owner-fleet"] ?? "")} ${String(req.headers["x-owner-vault"] ?? "")}`;
      const earlier = requestId ? [...jobs.values()].find((j) => j.request === requestId) : undefined;
      if (earlier) {
        return ops.get(earlier.id) === op ? json(200, earlier) : json(409, { error: "this request id already started another action", job: earlier.id });
      }
      // Every write names the fleet the page showed when the press was made;
      // the server acts only for that fleet, so a record replaced in between
      // never receives a press, or a queue removal, meant for the one before.
      const shown = req.headers["x-owner-fleet"];
      if (req.method === "POST") {
        let fleet: string | null = null;
        try {
          fleet = opts.fleet();
        } catch {
          fleet = null;
        }
        if (typeof shown !== "string" || shown === "" || fleet === null || fleet !== shown) {
          return json(409, { error: "the page shows another fleet than the one this signer acts on; refresh the page before acting" });
        }
      }
      const decline = /^\/owner\/decline\/([^/]+)$/.exec(path);
      if (decline) {
        if (req.method !== "POST") return json(405, { error: "owner actions are POST requests" });
        if (!PENDING_ID.test(decline[1]!)) return json(400, { error: "a request id is a transaction hash" });
        // A request already co-signed on chain is not declined by removing
        // its file: the removal only clears the queue. One whose co-sign was
        // sent and may still land is not removed at all.
        const open = await unreconciled();
        // The same admission as every owner write but the emergency freeze,
        // checked after the wait above, right before the removal: a job that
        // started, ended or became uncertain meanwhile is seen.
        const held = admission(req, false);
        if (held) return json(409, held);
        // A co-sign of this request may be running: removing its file then
        // would not stop the signature, only hide it.
        if (running) return json(409, { error: `busy: ${running.action}`, job: running.id });
        if (open?.kind === "unreadable") return json(503, { error: "the server cannot read its record of an earlier owner step", unreconciled: open });
        if (open && !open.confirmed && open.hash === decline[1]) {
          return json(409, { error: "a co-sign of this request may have been sent and may still land; it clears when the chain shows it or the request expires", unreconciled: open });
        }
        const cleared = open?.confirmed === true && open.hash === decline[1];
        try {
          const removed = opts.decline(decline[1]!, cleared ? "cleared" : "declined", shown as string);
          if (removed === "other-fleet") return json(409, { error: "the page shows another fleet than the one this signer acts on; refresh the page before acting" });
          if (!removed) return json(404, { error: "no such request is waiting" });
        } catch (err) {
          console.error(journalLine(`removing request ${decline[1]}`, err));
          return json(500, { error: "the request's file could not be removed" });
        }
        return cleared ? json(200, { cleared: decline[1], note: "it was already co-signed on chain; only its queue file was removed" }) : json(200, { declined: decline[1] });
      }
      const open = /^\/owner\/(deposit|cosign\/|limits)/.test(path) ? await unreconciled() : null;
      if (open) {
        return json(409, {
          error:
            open.kind === "unreadable"
              ? "the server cannot read its record of an earlier owner step"
              : !open.confirmed
                ? `an earlier owner ${open.kind === "limits" ? "limits change" : "co-sign"} may have been sent and is not settled on chain yet`
                : open.kind === "limits"
                  ? `the new limits of ${open.vault} are on chain but not yet in the server's record`
                  : `the co-signed request ${open.hash!.slice(0, 8)}… is on chain but still in the server's queue`,
          unreconciled: open,
        });
      }
      const cmd = ownerCommand(req.method ?? "", path, body, opts.vaults, opts.depositVault, opts.waiting);
      if ("error" in cmd) return json(cmd.status, { error: cmd.error });
      const held = admission(req, cmd.argv[0] === "freeze");
      if (held) return json(409, held);
      // A vault's own action also names that exact vault, never only its name.
      const vaultName = cmd.argv[0] === "deposit" || cmd.argv[0] === "vault-limits" ? cmd.argv[1]! : null;
      let vaultId: string | null = null;
      if (vaultName) {
        try {
          vaultId = opts.vaults().find((v) => v.name === vaultName)?.id ?? null;
        } catch {
          vaultId = null;
        }
        if (vaultId === null || req.headers["x-owner-vault"] !== vaultId) return json(409, { error: "the vault this page shows is not the one in this server's record; refresh before acting" });
      }
      if (running) return json(409, { error: `busy: ${running.action}`, job: running.id });

      // A co-sign or limits change is kept on disk before its command runs:
      // if this process stops while it is out, a fresh one still refuses
      // what relies on the queue and the record until the chain settles it.
      // When it cannot be kept, nothing is sent.
      const step = cmd.argv[0] === "cosign" ? "cosign" : cmd.argv[0] === "vault-limits" ? "limits" : null;
      if (step) {
        // Kept for the fleet the press was made for, never a later reading.
        const u: Unreconciled = { fleet: shown as string, kind: step, vault: step === "cosign" ? null : cmd.argv[1]!, hash: step === "cosign" ? cmd.argv[1]! : null, confirmed: false, signed: false };
        try {
          opts.unreconciled.set(u);
        } catch (err) {
          console.error(journalLine(`keeping the owner step before sending`, err));
          return json(503, { error: "the server could not keep a record of this step before sending it; nothing was sent" });
        }
        memo = u;
        generation++;
      }
      // The kept step this job owns, by its transaction: only that one is
      // updated or cleared by this job, never another's.
      let ownHash: string | null = step === "cosign" ? cmd.argv[1]! : null;
      const owns = (k: Unreconciled | null): k is Extract<Unreconciled, { kind: "limits" | "cosign" }> => step !== null && k !== null && k.kind === step && (k.hash === ownHash || (step === "limits" && k.hash === null));

      const job: Job = {
        id: randomBytes(8).toString("hex"),
        ...(/^[0-9a-f]{16}$/.test(requestId) ? { request: requestId } : {}),
        action: cmd.action,
        fleet: shown as string,
        vault: vaultId,
        state: "running",
        log: [],
        startedAt: Date.now(),
      };
      jobs.set(job.id, job);
      ops.set(job.id, op);
      // A long-running demo keeps only the latest jobs.
      for (const id of jobs.keys()) {
        if (jobs.size > KEEP_JOBS && id !== job.id) {
          jobs.delete(id);
          ops.delete(id);
        }
      }
      running = job;
      latest = job;
      const raw: string[] = [];
      // Whether the command said it signed: before that it sends nothing.
      let signed = false;
      let exit: number | undefined;
      const line = (text: string) => {
        raw.push(text);
        if (raw.length > 200) raw.shift();
        const receipt = receiptOf(text);
        if (receipt) job.log.push(receipt);
        // A co-sign or limits change the chain confirmed is kept as soon as
        // the CLI says so, before its own bookkeeping runs: if that, or this
        // process, stops halfway, the guard is already on disk. It clears
        // once the record or the queue shows the step.
        const reached = /^stage: (signed|confirmed) ([0-9a-f]{64})$/.exec(receipt ?? "");
        // A limits change's hash is first known when the command signs it.
        if (reached && step === "limits" && ownHash === null) ownHash = reached[2]!;
        if (reached && reached[2] === ownHash && owns(memo)) {
          signed = true;
          keep({ ...memo, hash: ownHash, signed: true, confirmed: memo.confirmed || reached[1] === "confirmed" });
        }
      };
      void opts
        .run(cmd.argv, line, { fleet: shown as string, vault: vaultId })
        .then((code) => {
          exit = code;
          job.state = code === 0 ? "done" : "failed";
        })
        .catch(() => {
          job.state = "failed";
        })
        .finally(() => {
          // A command that stopped before it signed sent nothing: this
          // process read every line it printed. A co-sign that confirmed and
          // then failed may have left its queue file: remove it once more
          // here. The kept step stays until the queue no longer lists it.
          const open = memo;
          if (job.state === "failed" && owns(open)) {
            if (!open.confirmed && !signed) keep(null);
            else if (open.confirmed && open.kind === "cosign" && open.hash === cmd.argv[1]) {
              try {
                opts.decline(open.hash, "cleared", shown as string);
              } catch (err) {
                console.error(journalLine(`clearing request ${open.hash}`, err));
              }
            }
          }
          if (job.state === "failed") job.log.push(`failed: ${failureOf(cmd.argv[0]!, raw, exit)}`);
          // A step kept as confirmed, or a receipt showing every transaction
          // on chain, has a known outcome: only the bookkeeping after it
          // failed, and a kept step holds what relies on it until the files agree.
          const known = (owns(memo) && memo.confirmed) || confirmedThrough(cmd.argv[0]!, job.log);
          if (job.state === "failed" && !stoppedBeforeSigning(job.log) && !known) unresolved = job;
          job.endedAt = Date.now();
          running = undefined;
        });
      return json(202, job);
    } catch {
      if (!res.headersSent) json(500, { error: "the signer could not answer this request" });
    }
  });
}
