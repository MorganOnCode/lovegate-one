import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FLEET_CHANGED_EXIT, PRE_SIGN_EXIT } from "../agent.js";
import { stoppedBeforeSigning } from "./owner-receipt.js";
import { createOwnerSigner, readUnreconciled, type Unreconciled, type VaultInfo } from "./owner-signer.js";

// The live demo's owner signer must run only the owner's commands, with
// checked arguments, from the console's own page, one at a time, and must
// send the page only a receipt it composed (the brief's constraints: owner
// actions only, Tailscale and loopback only, never expose the key).

const ORIGIN = "http://100.116.155.128:5180";
const ID = "86d47b7932894a3ea6a242368f4df82c4e0bb629616fccc96e63a98dec564374";
const HASH = "0b15b95efadb18b6ed835f11483d0e7e30ce05684b4670274f0699a246da1d0c";
// A disposable marker standing in for what a raw error can carry (a file's text, a URL).
const MARKER = "disposable-marker-91c2";
// Each vault's identity as a press names it: its name and the output it was created from.
const idOf = (name: string) => `${name}@${"a".repeat(64)}#0`;
// The fleet the deployment record names: its network and seed output.
const FLEET = "preprod:7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b#1";
const VAULTS: VaultInfo[] = [
  { name: "agent-1", ada: true, id: idOf("agent-1") },
  { name: "agent-3", ada: true, id: idOf("agent-3") },
  { name: "tokens", ada: false, id: idOf("tokens") },
];
let close: () => void = () => {};
afterEach(() => close());

async function start(
  opts: {
    lines?: string[];
    code?: number;
    vaults?: () => VaultInfo[];
    hold?: boolean;
    queued?: string[];
    waitingFor?: string[];
    stuck?: boolean;
    /** The step a signer that ran before this one kept on disk. */
    kept?: Unreconciled;
    /** The disk the kept step lives on refuses every write, or every write after the first. */
    readOnly?: boolean | "after-first";
    /** The kept step's file is there but cannot be read. */
    unreadable?: boolean;
    /** With hold: the command prints its lines, then runs on until released. */
    stopsAfterLines?: boolean;
    /** Chain lookups wait until releaseChain is called. */
    slowChain?: boolean;
    /** The lines and exit code of each command by its name, in place of lines and code. */
    byCommand?: Record<string, { lines: string[]; code: number }>;
  } = {},
) {
  const runs: string[][] = [];
  const targets: { fleet: string; vault: string | null }[] = [];
  const queue = new Set(opts.queued ?? []);
  const declined: string[] = [];
  // What each removal was logged as: declined, or cleared after an on-chain co-sign.
  const removals: string[] = [];
  // What the chain shows of each transaction; anything else is absent.
  const chain = new Map<string, "landed" | "failed">();
  let writes = 0;
  let releaseChain: () => void = () => {};
  const looked: string[] = [];
  const chainGate = opts.slowChain ? new Promise<void>((r) => (releaseChain = r)) : Promise.resolve();
  // The deployment record's transactions, and the signer's kept step.
  const recorded = new Set<string>();
  let kept: Unreconciled | null = opts.kept ?? null;
  // The deployment record: present, or absent while it is being rewritten.
  let fleet: string | null = FLEET;
  // The fleet the record holds when a queue file is removed, when a redeploy
  // replaced it after the press was admitted.
  let recordAtRemoval: string | null = null;
  const fleets: string[] = [];
  let release: () => void = () => {};
  const gate = opts.hold ? new Promise<void>((r) => (release = r)) : Promise.resolve();
  const server = createOwnerSigner({
    connection: "preprod via Koios public API",
    origins: [ORIGIN],
    fleet: () => fleet,
    vaults: opts.vaults ?? (() => VAULTS),
    depositVault: "agent-3",
    waiting: (vault) => (opts.waitingFor ?? []).includes(vault),
    decline: (id, how, named) => {
      if (named !== (recordAtRemoval ?? fleet)) return "other-fleet";
      declined.push(id);
      removals.push(`${how} ${id}`);
      // A queue folder the signer cannot write in.
      if (opts.stuck) throw new Error("EACCES: permission denied");
      return queue.delete(id);
    },
    queued: (id) => queue.has(id),
    recorded: (h) => recorded.has(h),
    unreconciled: {
      get: () => {
        if (opts.unreadable) throw new SyntaxError(`Unexpected token in JSON at position 3: ${MARKER}`);
        return kept;
      },
      set: (u) => {
        writes++;
        if (opts.readOnly === true || (opts.readOnly === "after-first" && writes > 1)) throw new Error("EROFS: read-only file system");
        kept = u;
      },
    },
    onChain: async (h) => {
      looked.push(h);
      await chainGate;
      return chain.get(h) ?? "absent";
    },
    run: async (argv, line, target) => {
      runs.push(argv);
      targets.push(target);
      fleets.push(target.fleet);
      if (!opts.stopsAfterLines) await gate;
      const given = opts.byCommand?.[argv[0]!];
      (given?.lines ?? opts.lines ?? []).forEach(line);
      if (opts.stopsAfterLines) await gate;
      return given?.code ?? opts.code ?? 0;
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  close = () => {
    release();
    server.close();
  };
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  /** The latest job the signer names, as a page reads it before drawing its controls. */
  const latest = async (): Promise<string> => (await (await fetch(`${base}/owner/info`)).json()).latest ?? "none";
  // A press names the fleet shown (this record's unless given; null names
  // none), the latest job the page read (a fresh reading unless `after`
  // names the one it was made on) and, for a body naming a vault, that
  // vault's identity unless given.
  const post = async (path: string, body?: unknown, origin = ORIGIN, request?: string, shownFleet: string | null = FLEET, shownVault?: string, after?: string) => {
    const named = (body as { name?: unknown } | undefined)?.name;
    const vault = shownVault ?? (typeof named === "string" ? idOf(named) : undefined);
    const seen = after ?? (await latest());
    return fetch(`${base}${path}`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "x-owner-after": seen,
        ...(request ? { "x-owner-request": request } : {}),
        ...(shownFleet ? { "x-owner-fleet": shownFleet } : {}),
        ...(vault ? { "x-owner-vault": vault } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
  const settled = async (id: string) => {
    for (;;) {
      const job = await (await fetch(`${base}/owner/jobs/${id}`)).json();
      if (job.state !== "running") return job;
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  /** Post, then wait for the job to end, so the next action is not refused as busy. */
  const act = async (path: string, body?: unknown) => {
    const res = await post(path, body);
    const job = await res.json();
    if (res.status === 202) await settled(job.id);
    return res.status;
  };
  const info = async () => (await (await fetch(`${base}/owner/info`)).json()) as { unreconciled: Unreconciled | null; unresolved: string | null };
  const recordGone = (gone: boolean) => void (fleet = gone ? null : FLEET);
  /** The record now holds fleet `f`, as after a redeploy or a switch back. */
  const recordHolds = (f: string) => void (fleet = f);
  return { replaceRecordAtRemoval: (f: string) => void (recordAtRemoval = f), runs, targets, fleets, declined, removals, chain, post, act, settled, release, base, queue, recorded, info, recordGone, recordHolds, latest, kept: () => kept, releaseChain: () => releaseChain(), looked };
}

describe("the owner signer", () => {
  it("runs each owner action as its own CLI command", async () => {
    const s = await start();
    expect(await s.act("/owner/freeze")).toBe(202);
    expect(await s.act("/owner/unfreeze")).toBe(202);
    expect(await s.act(`/owner/cosign/${ID}`)).toBe(202);
    expect(await s.act("/owner/limits", { name: "agent-3", budget: "30", cosign: "8" })).toBe(202);
    expect(s.runs).toEqual([["freeze"], ["unfreeze"], ["cosign", ID], ["vault-limits", "agent-3", "30", "8"]]);
  });

  // A press confirmed in the console must reach only the fleet and vault
  // the page showed, never ones that replaced them while it was open.
  it("acts only for the fleet and vault the press names, and tells the command which", async () => {
    const s = await start({ queued: [ID] });
    const statuses = [
      (await s.post("/owner/freeze", undefined, ORIGIN, undefined, null)).status,
      (await s.post("/owner/freeze", undefined, ORIGIN, undefined, "preprod:0000aaaa#1")).status,
      (await s.post(`/owner/decline/${ID}`, undefined, ORIGIN, undefined, "preprod:0000aaaa#1")).status,
      (await s.post("/owner/deposit", { name: "agent-3" }, ORIGIN, undefined, FLEET, `agent-3@${"b".repeat(64)}#0`)).status,
      (await s.post("/owner/limits", { name: "agent-3", budget: "30", cosign: "8" }, ORIGIN, undefined, FLEET, idOf("agent-1"))).status,
    ];
    expect(statuses).toEqual([409, 409, 409, 409, 409]);
    s.recordGone(true);
    expect((await s.post("/owner/freeze")).status).toBe(409);
    expect(s.runs).toEqual([]);
    expect(s.queue.has(ID)).toBe(true);
    s.recordGone(false);
    expect(await s.act("/owner/freeze")).toBe(202);
    expect(await s.act("/owner/deposit", { name: "agent-3" })).toBe(202);
    expect(s.runs).toEqual([["freeze"], ["deposit", "agent-3", "50"]]);
    expect(s.targets).toEqual([
      { fleet: FLEET, vault: null },
      { fleet: FLEET, vault: idOf("agent-3") },
    ]);
  });

  it("refuses requests that are not one of the owner actions with valid arguments", async () => {
    const s = await start();
    const statuses = [
      await s.act("/owner/close", { name: "agent-3" }),
      await s.act("/owner/cosign/ABC"),
      await s.act("/owner/limits", { name: "agent-9", budget: "30", cosign: "10" }),
      await s.act("/owner/limits", { name: "tokens", budget: "30", cosign: "10" }),
      await s.act("/owner/limits", { name: "agent-3", budget: "30; rm -rf /", cosign: "10" }),
      await s.act("/owner/limits", { name: "agent-3", budget: "5000", cosign: "10" }),
      await s.act("/owner/limits", { name: "agent-3", budget: "0", cosign: "0" }),
      await s.act("/owner/limits", { name: "agent-3", budget: "10", cosign: "20" }),
    ];
    expect(statuses).toEqual([404, 400, 400, 400, 400, 400, 400, 400]);
    expect(s.runs).toEqual([]);
  });

  // The approved console design: "Add 50 test ADA" is a fixed 50 ADA into the
  // live agent's vault, signed with the owner key; the page chooses neither
  // the amount nor another vault.
  it("adds exactly 50 test ADA to the demo's own vault, and nothing else", async () => {
    const s = await start();
    expect(await s.act("/owner/deposit", { name: "agent-3" })).toBe(202);
    const refused = [
      await s.act("/owner/deposit", { name: "agent-3", amount: "5000" }),
      await s.act("/owner/deposit", { name: "agent-1" }),
      await s.act("/owner/deposit", { name: "tokens" }),
      await s.act("/owner/deposit", {}),
    ];
    expect(refused).toEqual([400, 400, 400, 400]);
    expect(s.runs).toEqual([["deposit", "agent-3", "50"]]);
  });

  // A deposit or limits change would spend the vault output a waiting
  // request was built on, leaving it unsignable.
  it("holds a deposit or limits change while a refill request for that vault waits", async () => {
    const s = await start({ waitingFor: ["agent-3"] });
    const statuses = [await s.act("/owner/deposit", { name: "agent-3" }), await s.act("/owner/limits", { name: "agent-3", budget: "30", cosign: "8" })];
    expect(statuses).toEqual([409, 409]);
    expect(await s.act("/owner/limits", { name: "agent-1", budget: "30", cosign: "8" })).toBe(202);
    expect(s.runs).toEqual([["vault-limits", "agent-1", "30", "8"]]);
  });

  // The approved plan: every transaction shows Built, Signed, Sent and On chain.
  // A transaction the chain shows stays confirmed in the receipt even when
  // writing the deployment record afterwards fails.
  it("keeps a confirmed transaction confirmed when the record write after it fails", async () => {
    const s = await start({
      lines: ["  stage: built", `  stage: signed ${HASH}`, `  stage: sent ${HASH}`, `  stage: confirmed ${HASH}`, "Error: EACCES: permission denied, open 'deployments/preprod.json'"],
      code: 1,
    });
    const { id } = await (await s.post("/owner/deposit", { name: "agent-3" })).json();
    const log = (await s.settled(id)).log as string[];
    expect(log.slice(0, 4)).toEqual(["stage: built", `stage: signed ${HASH}`, `stage: sent ${HASH}`, `stage: confirmed ${HASH}`]);
    expect(log[4]).toMatch(/^failed: /);
  });

  // A confirmed owner step whose bookkeeping failed must not leave the queue
  // or the record saying what is no longer so: not to the agent, the signer's
  // own guard, or any page, and without signing again.
  it("removes a co-signed request from the queue once its refill is confirmed, even when the clean-up after it fails", async () => {
    const s = await start({
      queued: [ID],
      lines: [`  stage: signed ${ID}`, `  stage: sent ${ID}`, `  stage: confirmed ${ID}`, `Error: EACCES: permission denied, unlink 'pending/preprod/${ID}.json'`],
      code: 1,
    });
    const { id } = await (await s.post(`/owner/cosign/${ID}`)).json();
    await s.settled(id);
    expect(s.queue.has(ID)).toBe(false);
    expect((await s.info()).unreconciled).toBeNull();
  });

  it("refuses what relies on the queue while a confirmed co-sign stays in it, and lets it go once it is gone", async () => {
    const s = await start({ queued: [ID], stuck: true, lines: [`  stage: confirmed ${ID}`, "Error: EACCES: permission denied"], code: 1 });
    await s.settled((await (await s.post(`/owner/cosign/${ID}`)).json()).id);
    const open = { fleet: FLEET, kind: "cosign", vault: null, hash: ID, confirmed: true, signed: true };
    expect((await s.info()).unreconciled).toEqual(open);
    expect((await s.post(`/owner/cosign/${ID}`)).status).toBe(409);
    expect((await s.post("/owner/deposit", { name: "agent-3" })).status).toBe(409);
    expect((await s.post("/owner/freeze")).status).toBe(202);
    expect(s.runs.length).toBe(2);
    s.queue.delete(ID);
    expect((await s.info()).unreconciled).toBeNull();
  });

  // A co-sign sent but not seen on chain may still land until its request
  // expires: the request stays queued, cannot be declined, and nothing that
  // relies on the queue runs. The agent removes it once it expires by the
  // chain's time, when it can no longer land.
  it("leaves a co-sign request queued and holds the queue while its sent refill is not seen on chain", async () => {
    const s = await start({ queued: [ID], lines: [`  stage: signed ${ID}`, `  stage: sent ${ID}`, "Error: timed out waiting for the transaction"], code: 1 });
    const { id } = await (await s.post(`/owner/cosign/${ID}`)).json();
    await s.settled(id);
    expect(s.declined).toEqual([]);
    expect((await s.info()).unreconciled).toEqual({ fleet: FLEET, kind: "cosign", vault: null, hash: ID, confirmed: false, signed: true });
    expect((await s.post(`/owner/decline/${ID}`)).status).toBe(409);
    expect((await s.post("/owner/deposit", { name: "agent-3" })).status).toBe(409);
    s.queue.delete(ID);
    expect((await s.info()).unreconciled).toBeNull();
    expect(s.runs.length).toBe(1);
  });

  it("keeps a step another job owns when an emergency freeze fails", async () => {
    const s = await start({
      byCommand: {
        "vault-limits": { lines: [`  stage: signed ${HASH}`, `  stage: sent ${HASH}`, "Error: timed out waiting for the transaction"], code: 1 },
        freeze: { lines: ["Error: the provider refused"], code: 1 },
      },
    });
    expect(await s.act("/owner/limits", { name: "agent-3", budget: "30", cosign: "8" })).toBe(202);
    const pending = { fleet: FLEET, kind: "limits", vault: "agent-3", hash: HASH, confirmed: false, signed: true };
    expect(s.kept()).toEqual(pending);
    expect(await s.act("/owner/freeze")).toBe(202);
    // On disk, as a restarted signer reads it, and in this one.
    expect(s.kept()).toEqual(pending);
    expect((await s.info()).unreconciled).toEqual(pending);
  });

  it("says a kept step was not signed yet, so nothing of it was sent", async () => {
    const s = await start({ queued: [ID], hold: true, stopsAfterLines: true, lines: ["  stage: built"] });
    expect((await s.post(`/owner/cosign/${ID}`)).status).toBe(202);
    expect(s.kept()).toMatchObject({ kind: "cosign", hash: ID, confirmed: false, signed: false });
  });

  // A chain lookup for an old step still under way must not overwrite the
  // step of a job admitted meanwhile.
  it("settles one kept step at a time, so an older lookup never overwrites a newer job's step", async () => {
    const OTHER = "1c".repeat(32);
    const s = await start({ queued: [ID, OTHER], slowChain: true, hold: true, kept: { fleet: FLEET, kind: "cosign", vault: null, hash: ID, confirmed: false, signed: true } });
    const looking = s.info();
    while (s.looked.length === 0) await new Promise((r) => setTimeout(r, 5));
    // While that lookup waits, the agent removes the expired request and a
    // co-sign of another one is pressed; then the chain answers it landed.
    s.queue.delete(ID);
    s.chain.set(ID, "landed");
    const pressed = s.post(`/owner/cosign/${OTHER}`);
    await new Promise((r) => setTimeout(r, 50));
    s.releaseChain();
    await looking;
    expect((await pressed).status).toBe(202);
    expect(s.kept()).toMatchObject({ kind: "cosign", hash: OTHER, confirmed: false });
  });

  // A record replaced while the chain is read for a kept
  // co-sign is another fleet's, whose empty queue says nothing of it; the
  // confirmed co-sign's bookkeeping stays owed to its own fleet.
  it("keeps a co-sign confirmed during its chain lookup while the record turned to another fleet meanwhile", async () => {
    const other = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    const s = await start({ queued: [ID], slowChain: true, kept: { fleet: FLEET, kind: "cosign", vault: null, hash: ID, confirmed: false, signed: true } });
    const reading = s.info();
    while (s.looked.length === 0) await new Promise((r) => setTimeout(r, 5));
    s.recordHolds(other);
    s.queue.delete(ID);
    s.chain.set(ID, "landed");
    s.releaseChain();
    expect((await reading).unreconciled).toEqual({ fleet: FLEET, kind: "cosign", vault: null, hash: ID, confirmed: true, signed: true });
    expect(s.kept()).toEqual({ fleet: FLEET, kind: "cosign", vault: null, hash: ID, confirmed: true, signed: true });
  });

  // A decline admitted on one reading of the signer must
  // not remove a request after another owner action began and ended while
  // the decline waited for the chain.
  it("declines nothing when another owner action ran while the decline waited for the chain", async () => {
    const s = await start({ queued: [ID], slowChain: true, kept: { fleet: FLEET, kind: "limits", vault: "agent-3", hash: HASH, confirmed: false, signed: true } });
    // The page's reading from before any job.
    const reading = "none";
    const declining = s.post(`/owner/decline/${ID}`, undefined, ORIGIN, undefined, FLEET, undefined, reading);
    while (s.looked.length === 0) await new Promise((r) => setTimeout(r, 5));
    const freeze = (await (await s.post("/owner/freeze", undefined, ORIGIN, undefined, FLEET, undefined, reading)).json()) as { id: string };
    await s.settled(freeze.id);
    s.releaseChain();
    const answer = await declining;
    expect([answer.status, ((await answer.json()) as { error: string }).error]).toEqual([409, "another owner action started since this page last read the signer; refresh the page and check it before acting"]);
    expect(s.queue.has(ID)).toBe(true);
    expect(s.declined).toEqual([]);
  });

  // A drain check reads whether a job runs from /owner/info: it must not
  // report the signer idle while a freeze admitted during a chain lookup runs.
  it("reports the job that runs once a chain lookup for a kept step ends", async () => {
    const s = await start({ slowChain: true, hold: true, kept: { fleet: FLEET, kind: "limits", vault: "agent-3", hash: HASH, confirmed: false, signed: true } });
    const reading = fetch(`${s.base}/owner/info`).then((r) => r.json() as Promise<{ running: string | null }>);
    while (s.looked.length === 0) await new Promise((r) => setTimeout(r, 5));
    // The page's reading from before the lookup: no job yet.
    const freeze = (await (await s.post("/owner/freeze", undefined, ORIGIN, undefined, FLEET, undefined, "none")).json()) as { id: string };
    s.releaseChain();
    expect((await reading).running).toBe(freeze.id);
  });

  // A step kept by a signer from before the signed field: its stage is not known.
  it("reads a step kept without a signed field as of unknown stage, still a guard", () => {
    const file = join(mkdtempSync(join(tmpdir(), "owner-kept-")), "kept.json");
    writeFileSync(file, JSON.stringify({ fleet: FLEET, kind: "cosign", vault: null, hash: ID, confirmed: false }));
    expect(readUnreconciled(file)).toEqual({ fleet: FLEET, kind: "cosign", vault: null, hash: ID, confirmed: false });
  });

  it("lets a command that stopped before it signed go, since it sent nothing", async () => {
    const s = await start({ queued: [ID], lines: ["  stage: built", "Error: the vault's output is gone"], code: 1 });
    await s.settled((await (await s.post(`/owner/cosign/${ID}`)).json()).id);
    expect((await s.info()).unreconciled).toBeNull();
    expect(s.queue.has(ID)).toBe(true);
  });

  // A signer stopped while its step was out leaves only the kept file: a
  // fresh one reads the chain, never signs again, and holds until it can tell.
  it("settles a step a stopped signer sent from the chain and the files, without signing again", async () => {
    const pending = { fleet: FLEET, kind: "limits" as const, vault: "agent-3", hash: HASH, confirmed: false };
    const s = await start({ kept: pending });
    expect((await s.info()).unreconciled).toEqual(pending);
    expect((await s.post("/owner/deposit", { name: "agent-3" })).status).toBe(409);
    s.chain.set(HASH, "landed");
    expect((await s.info()).unreconciled).toEqual({ ...pending, confirmed: true });
    expect(s.kept()).toEqual({ ...pending, confirmed: true });
    s.recorded.add(HASH);
    expect((await s.info()).unreconciled).toBeNull();
    expect(s.runs).toEqual([]);
  });

  // A redeploy between a sent step and its settlement must not drop the
  // step while its transaction may still land, nor, once it landed, the
  // bookkeeping owed to its own fleet's record.
  it("keeps a step sent for a fleet the record no longer holds until that fleet's record lists it", async () => {
    const before = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    const pending = { fleet: before, kind: "limits" as const, vault: "agent-3", hash: HASH, confirmed: false, signed: true };
    const s = await start({ kept: pending });
    expect((await s.info()).unreconciled).toEqual(pending);
    expect((await s.post("/owner/deposit", { name: "agent-3" })).status).toBe(409);
    s.chain.set(HASH, "landed");
    expect((await s.info()).unreconciled).toEqual({ ...pending, confirmed: true });
    expect(s.kept()).toEqual({ ...pending, confirmed: true });
    // Back on its own fleet, whose record has not listed it yet, then has.
    s.recordHolds(before);
    expect((await s.info()).unreconciled).toEqual({ ...pending, confirmed: true });
    s.recorded.add(HASH);
    expect((await s.info()).unreconciled).toBeNull();
    expect(s.kept()).toBeNull();
  });

  it("lets a step a stopped signer sent go once the chain shows its scripts failed", async () => {
    const s = await start({ kept: { fleet: FLEET, kind: "limits", vault: "agent-3", hash: HASH, confirmed: false } });
    s.chain.set(HASH, "failed");
    expect((await s.info()).unreconciled).toBeNull();
  });

  it("holds a step a stopped signer kept before it knew the transaction, since nothing tells whether it was sent", async () => {
    const s = await start({ kept: { fleet: FLEET, kind: "limits", vault: "agent-3", hash: null, confirmed: false } });
    expect((await s.post("/owner/limits", { name: "agent-3", budget: "30", cosign: "8" })).status).toBe(409);
    expect(s.runs).toEqual([]);
  });

  it("holds every action that relies on the queue or the record while its kept step cannot be read", async () => {
    const s = await start({ queued: [ID], unreadable: true });
    expect((await s.info()).unreconciled).toMatchObject({ kind: "unreadable" });
    expect((await s.post("/owner/deposit", { name: "agent-3" })).status).toBe(409);
    expect((await s.post(`/owner/cosign/${ID}`)).status).toBe(409);
    expect((await s.post(`/owner/decline/${ID}`)).status).toBe(503);
    expect((await s.post("/owner/freeze")).status).toBe(202);
    expect(s.runs).toEqual([["freeze"]]);
  });

  it("logs a failure as its kind, never its own words", async () => {
    const s = await start({ unreadable: true });
    const errors: string[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void errors.push(args.map(String).join(" "));
    try {
      await s.info();
    } finally {
      console.error = error;
    }
    expect(errors).toEqual(["reading the kept owner step, SyntaxError"]);
  });

  it("holds the record's old limits as unknown after a confirmed change the record missed, until the record lists it", async () => {
    const s = await start({ lines: [`  stage: confirmed ${HASH}`, "Error: EACCES: permission denied, open 'deployments/preprod.json'"], code: 1 });
    await s.settled((await (await s.post("/owner/limits", { name: "agent-3", budget: "30", cosign: "8" })).json()).id);
    expect((await s.info()).unreconciled).toEqual({ fleet: FLEET, kind: "limits", vault: "agent-3", hash: HASH, confirmed: true, signed: true });
    expect((await s.post("/owner/limits", { name: "agent-3", budget: "20", cosign: "8" })).status).toBe(409);
    expect((await s.post("/owner/deposit", { name: "agent-3" })).status).toBe(409);
    s.recorded.add(HASH);
    expect((await s.info()).unreconciled).toBeNull();
    expect((await s.post("/owner/deposit", { name: "agent-3" })).status).toBe(202);
  });

  it("keeps a confirmed change as soon as the command reports it, before its bookkeeping ends", async () => {
    const s = await start({ hold: true, stopsAfterLines: true, lines: [`  stage: confirmed ${HASH}`] });
    await s.post("/owner/limits", { name: "agent-3", budget: "30", cosign: "8" });
    expect((await s.info()).unreconciled).toEqual({ fleet: FLEET, kind: "limits", vault: "agent-3", hash: HASH, confirmed: true, signed: true });
  });

  it("keeps a confirmed step a signer before it kept, until the files agree", async () => {
    const s = await start({ kept: { fleet: FLEET, kind: "limits", vault: "agent-3", hash: HASH, confirmed: true } });
    expect((await s.post("/owner/deposit", { name: "agent-3" })).status).toBe(409);
    s.recorded.add(HASH);
    expect((await s.info()).unreconciled).toBeNull();
  });

  it("sends nothing when the disk refuses to keep the step first", async () => {
    const s = await start({ readOnly: true });
    const res = await s.post("/owner/limits", { name: "agent-3", budget: "30", cosign: "8" });
    expect([res.status, (await res.json()).error]).toEqual([503, "the server could not keep a record of this step before sending it; nothing was sent"]);
    expect(s.runs).toEqual([]);
  });

  it("keeps its guard when the disk refuses to keep the step once it is sent", async () => {
    const s = await start({ readOnly: "after-first", lines: [`  stage: confirmed ${HASH}`, "Error: EROFS: read-only file system, open 'deployments/preprod.json'"], code: 1 });
    await s.settled((await (await s.post("/owner/limits", { name: "agent-3", budget: "30", cosign: "8" })).json()).id);
    expect((await s.info()).unreconciled).toEqual({ fleet: FLEET, kind: "limits", vault: "agent-3", hash: HASH, confirmed: true, signed: true });
    expect((await s.post("/owner/deposit", { name: "agent-3" })).status).toBe(409);
  });

  it("keeps its guard while the deployment record is absent", async () => {
    const s = await start({ kept: { fleet: FLEET, kind: "limits", vault: "agent-3", hash: HASH, confirmed: true } });
    s.recordGone(true);
    expect((await s.info()).unreconciled).toMatchObject({ hash: HASH });
    s.recordGone(false);
    expect((await s.info()).unreconciled).toMatchObject({ hash: HASH });
  });

  it("says a request already co-signed on chain was cleared, not declined", async () => {
    const s = await start({ queued: [ID], kept: { fleet: FLEET, kind: "cosign", vault: null, hash: ID, confirmed: true } });
    const res = await s.post(`/owner/decline/${ID}`);
    expect([res.status, await res.json()]).toEqual([200, { cleared: ID, note: "it was already co-signed on chain; only its queue file was removed" }]);
    expect(s.removals).toEqual([`cleared ${ID}`]);
    expect((await s.info()).unreconciled).toBeNull();
  });

  it("passes each transaction's stages to the page in order", async () => {
    const s = await start({ lines: ["  stage: built", `  stage: signed ${HASH}`, `  stage: sent ${HASH}`, `  stage: confirmed ${HASH}`, `  vault agent-3 deposit of 50 ADA: ${HASH}`] });
    const { id } = await (await s.post("/owner/deposit", { name: "agent-3" })).json();
    expect((await s.settled(id)).log).toEqual(["stage: built", `stage: signed ${HASH}`, `stage: sent ${HASH}`, `stage: confirmed ${HASH}`, `vault agent-3 deposit of 50 ADA: ${HASH}`]);
  });

  it("passes the deposit's step and hash to the page as its receipt", async () => {
    const s = await start({ lines: [`  vault agent-3 deposit of 50 ADA: ${HASH}`] });
    const { id } = await (await s.post("/owner/deposit", { name: "agent-3" })).json();
    expect((await s.settled(id)).log).toEqual([`vault agent-3 deposit of 50 ADA: ${HASH}`]);
  });

  // The approved plan's Decline: the server deletes the waiting request; no transaction.
  it("declines a waiting request by removing it, without running a command", async () => {
    const s = await start({ queued: [ID] });
    const first = await s.post(`/owner/decline/${ID}`);
    const again = await s.post(`/owner/decline/${ID}`);
    expect([first.status, again.status]).toEqual([200, 404]);
    expect(s.declined).toEqual([ID, ID]);
    expect(s.runs).toEqual([]);
  });

  // Only the emergency freeze passes an action of unknown outcome or a
  // reading older than the latest job; a decline does not.
  it("declines nothing after an action of unknown outcome, or on an old reading of the signer", async () => {
    const s = await start({ queued: [ID], lines: [`  fleet frozen (propose): ${HASH}`, "Error: timed out waiting for the transaction"], code: 1 });
    const reading = await s.latest();
    const failed = (await (await s.post("/owner/freeze")).json()).id as string;
    await s.settled(failed);
    const held = await s.post(`/owner/decline/${ID}`);
    expect([held.status, (await held.json()).unresolved]).toEqual([409, failed]);
    await fetch(`${s.base}/owner/acknowledge/${failed}`, { method: "POST", headers: { origin: ORIGIN, "x-owner-fleet": FLEET } });
    expect((await s.post(`/owner/decline/${ID}`, undefined, ORIGIN, undefined, FLEET, undefined, reading)).status).toBe(409);
    expect(s.queue.has(ID)).toBe(true);
    expect((await s.post(`/owner/decline/${ID}`)).status).toBe(200);
  });

  // A redeploy that replaces the record after a decline was admitted must
  // not have the new fleet's queue file removed for the old fleet's press.
  it("removes a declined request only from the record of the fleet the press named", async () => {
    const s = await start({ queued: [ID] });
    s.replaceRecordAtRemoval("preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0");
    const refused = await s.post(`/owner/decline/${ID}`);
    expect(refused.status).toBe(409);
    expect(s.queue.has(ID)).toBe(true);
    expect(s.declined).toEqual([]);
  });

  it("refuses a decline that names no request, comes from another page, or lands while a co-sign runs", async () => {
    const s = await start({ queued: [ID], hold: true });
    const statuses = [(await s.post("/owner/decline/ABC")).status, (await s.post(`/owner/decline/${ID}`, undefined, "https://example.com")).status];
    expect((await s.post(`/owner/cosign/${ID}`)).status).toBe(202);
    statuses.push((await s.post(`/owner/decline/${ID}`)).status);
    expect(statuses).toEqual([400, 403, 409]);
    expect(s.declined).toEqual([]);
  });

  it("refuses an owner action from any page but the console's", async () => {
    const s = await start();
    const statuses = [(await s.post("/owner/freeze", undefined, "https://example.com")).status, (await s.post("/owner/freeze", undefined, "")).status];
    expect(statuses).toEqual([403, 403]);
    expect(s.runs).toEqual([]);
  });

  it("runs nothing for a press made for another fleet than the one it acts on", async () => {
    // A page still showing the fleet a redeploy replaced, or one that names none.
    const s = await start();
    const other = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    const answers = [await s.post("/owner/freeze", undefined, ORIGIN, undefined, other), await s.post(`/owner/cosign/${ID}`, undefined, ORIGIN, undefined, null)];
    expect(answers.map((r) => r.status)).toEqual([409, 409]);
    expect((await answers[0]!.json()).error).toBe("the page shows another fleet than the one this signer acts on; refresh the page before acting");
    expect(s.runs).toEqual([]);
  });

  it("runs only the first of two presses made on the same reading of it", async () => {
    // Two tabs, or two browsers, each read the signer, then press before
    // either sees the other's press; the second, and a press naming no
    // reading, run nothing.
    const s = await start();
    const reading = await s.latest();
    const first = await s.post("/owner/freeze", undefined, ORIGIN, undefined, FLEET, undefined, reading);
    await s.settled((await first.json()).id);
    const second = await s.post(`/owner/cosign/${ID}`, undefined, ORIGIN, undefined, FLEET, undefined, reading);
    const unnamed = await s.post("/owner/unfreeze", undefined, ORIGIN, undefined, FLEET, undefined, "");
    expect([first.status, second.status, unnamed.status]).toEqual([202, 409, 409]);
    expect((await second.json()).error).toBe("another owner action started since this page last read the signer; refresh the page and check it before acting");
    expect(s.runs).toEqual([["freeze"]]);
  });

  it("runs no other press after an action of unknown outcome until a page acknowledges it", async () => {
    // A tab that read the signer after the failed job, but before the first
    // tab's saved press reached it, must not start a second command.
    const s = await start({ lines: [`  fleet frozen (propose): ${HASH}`, "Error: timed out waiting for the transaction"], code: 1 });
    const failed = (await (await s.post("/owner/freeze")).json()).id as string;
    await s.settled(failed);
    const refused = await s.post(`/owner/cosign/${ID}`);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: `the outcome of "freeze the fleet" (job ${failed}) is not known yet: check the fleet, the queue and the vault on chain and confirm it on the page before acting again`,
      unresolved: failed,
    });
    // The page learns which fleet the held job ran for, the only one whose page may acknowledge it.
    expect(await (await fetch(`${s.base}/owner/info`)).json()).toMatchObject({ unresolved: failed, unresolvedFleet: FLEET });
    const ack = (origin: string, fleet: string) => fetch(`${s.base}/owner/acknowledge/${failed}`, { method: "POST", headers: { origin, "x-owner-fleet": fleet } });
    expect((await ack("https://example.com", FLEET)).status).toBe(403);
    // A page showing another fleet checked another chain: the job stays held.
    const other = await ack(ORIGIN, "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0");
    expect(other.status).toBe(409);
    expect((await other.json()).unresolved).toBe(failed);
    expect((await s.post("/owner/unfreeze")).status).toBe(409);
    expect((await ack(ORIGIN, FLEET)).status).toBe(200);
    expect((await s.post("/owner/unfreeze")).status).toBe(202);
    expect(s.runs).toEqual([["freeze"], ["unfreeze"]]);
  });

  it("runs the next press after a co-sign refused before signing", async () => {
    const s = await start({ lines: [], code: PRE_SIGN_EXIT.mismatch });
    await s.settled((await (await s.post(`/owner/cosign/${ID}`)).json()).id);
    expect((await s.post("/owner/freeze")).status).toBe(202);
  });

  it("runs one action at a time", async () => {
    const s = await start({ hold: true });
    const first = await s.post("/owner/freeze");
    const second = await s.post("/owner/unfreeze");
    expect([first.status, second.status]).toEqual([202, 409]);
    expect(s.runs).toEqual([["freeze"]]);
  });

  it("sends the page a receipt of steps and hashes, never the command's own output", async () => {
    const phrase = "abandon ability able about above absent absorb abstract absurd abuse access accident";
    const s = await start({
      lines: [
        "Network: preprod via Koios public API",
        `  fleet frozen (propose): ${HASH}`,
        "  waiting until 2026-12-11T05:10:00.000Z to apply.....",
        `OWNER_MNEMONIC=${phrase}`,
        "Refusing to co-sign: the selected request is not the transaction",
      ],
      code: 1,
    });
    const { id } = await (await s.post("/owner/freeze")).json();
    const job = await s.settled(id);
    expect(job.state).toBe("failed");
    expect(job.log).toEqual([
      `fleet frozen (propose): ${HASH}`,
      "waiting until 2026-12-11T05:10:00.000Z to apply",
      "failed: it stopped, and a transaction may already be submitted: refresh and check the fleet, the queue and the vault on chain before acting again",
    ]);
    // A freeze whose proposal confirmed signed something, whatever text
    // followed: the page keeps owner actions off.
    expect(stoppedBeforeSigning(job.log)).toBe(false);
  });

  it("tells the page a co-sign refused before signing sent nothing", async () => {
    const s = await start({ lines: ["Network: preprod via Koios public API", "Refusing to co-sign: the selected request is not the transaction"], code: PRE_SIGN_EXIT.mismatch });
    const { id } = await (await s.post(`/owner/cosign/${ID}`)).json();
    const job = await s.settled(id);
    expect(job.log).toEqual(["failed: refused before signing: the request does not match its transaction or has expired"]);
    // The page reads this as nothing sent.
    expect(stoppedBeforeSigning(job.log)).toBe(true);
  });

  it("does not call a co-sign a refusal before signing for refusal words in output that ended otherwise", async () => {
    // The command's
    // output can hold a provider's error text after a submit; only the
    // CLI's exit code for a refusal names one.
    const s = await start({ lines: ["Error: the provider answered: Refusing to co-sign: is not a pending co-sign id"], code: 1 });
    const { id } = await (await s.post(`/owner/cosign/${ID}`)).json();
    const job = await s.settled(id);
    expect(job.log).toEqual([
      "failed: it stopped, and a transaction may already be submitted: refresh and check the fleet, the queue and the vault on chain before acting again",
    ]);
    expect(stoppedBeforeSigning(job.log)).toBe(false);
  });

  it("names no co-sign refusal for another command, though it exits with a co-sign refusal's code", async () => {
    // Only a co-sign can
    // refuse a request before signing.
    const s = await start({ lines: [], code: PRE_SIGN_EXIT.mismatch });
    const job = await s.settled((await (await s.post("/owner/freeze")).json()).id);
    expect(job.log).toEqual(["failed: it stopped, and a transaction may already be submitted: refresh and check the fleet, the queue and the vault on chain before acting again"]);
    expect(stoppedBeforeSigning(job.log)).toBe(false);
  });

  it("names no refusal before signing for a co-sign that confirmed a step, whatever its exit code", async () => {
    // A confirmed step was signed.
    const s = await start({ lines: [`owner co-signed refill: ${HASH}`], code: PRE_SIGN_EXIT.notARequest });
    const job = await s.settled((await (await s.post(`/owner/cosign/${ID}`)).json()).id);
    expect(job.log).toEqual([
      `owner co-signed refill: ${HASH}`,
      "failed: it stopped, and a transaction may already be submitted: refresh and check the fleet, the queue and the vault on chain before acting again",
    ]);
    expect(stoppedBeforeSigning(job.log)).toBe(false);
  });

  it("runs its command for the fleet it checked, and says nothing was sent when the record names another as it starts", async () => {
    // The command's own reads of
    // the record refuse another fleet (FLEET_CHANGED_EXIT) before it signs.
    const s = await start({ lines: [], code: FLEET_CHANGED_EXIT });
    const job = await s.settled((await (await s.post("/owner/unfreeze")).json()).id);
    expect(s.fleets).toEqual([FLEET]);
    expect(job.log).toEqual(["failed: refused before signing: the deployment record no longer holds the fleet or vault the page showed; refresh the page"]);
    expect(stoppedBeforeSigning(job.log)).toBe(true);
  });

  // A deposit on chain whose bookkeeping failed has a known outcome: the
  // page reads it from the receipt, and no press waits on an operator check.
  it("holds no press after a job whose receipt shows every transaction on chain", async () => {
    const s = await start({ lines: [`  vault agent-3 deposit of 50 ADA: ${HASH}`, "Error: EACCES: permission denied, open 'deployments/preprod.json'"], code: 1 });
    const job = await s.settled((await (await s.post("/owner/deposit", { name: "agent-3" })).json()).id);
    expect(job.state).toBe("failed");
    expect((await s.info()).unresolved).toBeNull();
    expect((await s.post("/owner/unfreeze")).status).toBe(202);
  });

  // The record is checked again before a confirmed transaction is written
  // into it; that refusal comes after the submit, with the same exit code.
  it("does not call a fleet refusal after a confirmed step a refusal before signing", async () => {
    const s = await start({ lines: [`  stage: confirmed ${HASH}`], code: FLEET_CHANGED_EXIT });
    const job = await s.settled((await (await s.post("/owner/unfreeze")).json()).id);
    expect(job.log.at(-1)).toBe("failed: it stopped, and a transaction may already be submitted: refresh and check the fleet, the queue and the vault on chain before acting again");
    expect(stoppedBeforeSigning(job.log)).toBe(false);
    expect((await s.info()).unresolved).toBe(job.id);
  });

  it("does not tell the operator to sign again after a command stopped for an unknown reason", async () => {
    const s = await start({ lines: [`  fleet frozen (propose): ${HASH}`, "Error: timed out waiting for the transaction"], code: 1 });
    const { id } = await (await s.post("/owner/freeze")).json();
    const job = await s.settled(id);
    expect(job.log).toEqual([
      `fleet frozen (propose): ${HASH}`,
      "failed: it stopped, and a transaction may already be submitted: refresh and check the fleet, the queue and the vault on chain before acting again",
    ]);
    // The page keeps owner actions off for this one.
    expect(stoppedBeforeSigning(job.log)).toBe(false);
  });

  // main's provider wording for a refused submit (failureText) must still
  // reach the page as an unknown outcome naming the hash, never as a failure.
  it("names the hash of a submit whose outcome is unknown", async () => {
    const s = await start({ lines: [`the provider answered 429 to the submit and could not confirm transaction ${HASH}; its outcome is unknown`], code: 1 });
    const { id } = await (await s.post("/owner/deposit", { name: "agent-3" })).json();
    expect((await s.settled(id)).log).toEqual([`failed: it submitted transaction ${HASH}, but the provider was over its limit and the chain does not show it yet: outcome unknown, so check that hash before acting again`]);
  });

  it("does not call a co-sign whose queue file is gone a refusal before signing", async () => {
    // cosign removes its queue file after the transaction confirms, so a
    // missing file can come after the submit.
    const s = await start({ lines: [`Error: ENOENT: no such file or directory, open 'pending/preprod/${ID}.json'`], code: 1 });
    const { id } = await (await s.post(`/owner/cosign/${ID}`)).json();
    const job = await s.settled(id);
    expect(job.log).toEqual([
      "failed: it stopped, and a transaction may already be submitted: refresh and check the fleet, the queue and the vault on chain before acting again",
    ]);
  });

  it("finds the job a page's request started, so a lost answer is never resent", async () => {
    const s = await start();
    const started = await (await s.post("/owner/unfreeze", undefined, ORIGIN, "00112233aabbccdd")).json();
    const found = await (await fetch(`${s.base}/owner/requests/00112233aabbccdd`)).json();
    expect(found.id).toBe(started.id);
    expect((await fetch(`${s.base}/owner/requests/ffffffffffffffff`)).status).toBe(404);
  });

  // One press signs once: the same request delivered again after its job
  // ended must not run the command a second time.
  it("gives a press delivered again the job it started, without running it twice", async () => {
    const s = await start();
    const first = await s.post("/owner/deposit", { name: "agent-3" }, ORIGIN, "00112233aabbccdd");
    const started = await first.json();
    expect(first.status).toBe(202);
    await s.settled(started.id);
    const again = await s.post("/owner/deposit", { name: "agent-3" }, ORIGIN, "00112233aabbccdd");
    expect(again.status).toBe(200);
    expect((await again.json()).id).toBe(started.id);
    expect((await s.post("/owner/freeze", undefined, ORIGIN, "00112233aabbccdd")).status).toBe(409);
    expect(s.runs).toEqual([["deposit", "agent-3", "50"]]);
  });

  // The match is on the exact operation, made before the queue and vault
  // checks: a refill that started waiting after the first delivery does not
  // turn the same press into "not started", and two co-sign requests whose
  // shortened labels agree are still told apart by their full hashes.
  it("matches a press delivered again on its exact operation, before the checks that may have changed", async () => {
    const waitingFor: string[] = [];
    const s = await start({ waitingFor });
    const started = await (await s.post("/owner/deposit", { name: "agent-3" }, ORIGIN, "00112233aabbccdd")).json();
    await s.settled(started.id);
    waitingFor.push("agent-3");
    const again = await s.post("/owner/deposit", { name: "agent-3" }, ORIGIN, "00112233aabbccdd");
    expect([again.status, (await again.json()).id]).toEqual([200, started.id]);

    const first = await (await s.post(`/owner/cosign/${ID}`, undefined, ORIGIN, "aabbccdd00112233")).json();
    await s.settled(first.id);
    const sameLabel = `${ID.slice(0, 8)}${"0".repeat(56)}`;
    expect((await s.post(`/owner/cosign/${sameLabel}`, undefined, ORIGIN, "aabbccdd00112233")).status).toBe(409);
    expect(s.runs).toEqual([
      ["deposit", "agent-3", "50"],
      ["cosign", ID],
    ]);
  });

  it("answers other actions when the deployment record cannot be read", async () => {
    const s = await start({
      vaults: () => {
        throw new Error("Unexpected token");
      },
    });
    expect(await s.act("/owner/limits", { name: "agent-3", budget: "30", cosign: "8" })).toBe(503);
    expect(await s.act("/owner/freeze")).toBe(202);
    expect(s.runs).toEqual([["freeze"]]);
  });

  it("keeps only the latest twenty jobs", async () => {
    const s = await start();
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) {
      const { id } = await (await s.post("/owner/freeze")).json();
      await s.settled(id);
      ids.push(id);
    }
    expect((await fetch(`${s.base}/owner/jobs/${ids[0]}`)).status).toBe(404);
    expect((await fetch(`${s.base}/owner/jobs/${ids[20]}`)).status).toBe(200);
  });
});
