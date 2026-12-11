import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { createOwnerSigner } from "./owner-signer.js";

// The live demo's owner signer must run only the owner's four commands, with
// checked arguments, from the console's own page, one at a time, and must not
// serve a recovery phrase in a job log (the brief's constraints: owner
// actions only, Tailscale and loopback only, never expose the key).

const ORIGIN = "http://100.116.155.128:5180";
const ID = "86d47b79c1e3a0f52b6d4e8a9c7f1b2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b";
let close: () => void = () => {};
afterEach(() => close());

async function start(lines: string[] = ["  fleet frozen (apply): ab12"], code = 0) {
  const runs: string[][] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const server = createOwnerSigner({
    connection: "preprod via Koios public API",
    origins: [ORIGIN],
    vaults: () => ["agent-1", "agent-3"],
    run: async (argv, line) => {
      runs.push(argv);
      await gate;
      lines.forEach(line);
      return code;
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  close = () => {
    release();
    server.close();
  };
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body?: unknown, origin = ORIGIN) =>
    fetch(`${base}${path}`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const job = async (id: string) => (await fetch(`${base}/owner/jobs/${id}`)).json();
  return { runs, post, job, release };
}

describe("the owner signer", () => {
  it("runs each owner action as its CLI command", async () => {
    const s = await start();
    const answers = [
      await s.post("/owner/freeze"),
    ];
    s.release();
    await new Promise((r) => setTimeout(r, 20));
    answers.push(await s.post("/owner/unfreeze"));
    await new Promise((r) => setTimeout(r, 20));
    answers.push(await s.post(`/owner/cosign/${ID}`));
    await new Promise((r) => setTimeout(r, 20));
    answers.push(await s.post("/owner/limits", { name: "agent-3", budget: "30", cosign: "10" }));
    expect(answers.map((a) => a.status)).toEqual([202, 202, 202, 202]);
    expect(s.runs).toEqual([["freeze"], ["unfreeze"], ["cosign", ID], ["vault-limits", "agent-3", "30", "10"]]);
  });

  it("refuses everything else without running a command", async () => {
    const s = await start();
    const refusals = await Promise.all([
      s.post("/owner/close", { name: "agent-3" }),
      s.post("/owner/cosign/../../.env.local"),
      s.post("/owner/cosign/ABC"),
      s.post("/owner/limits", { name: "agent-9", budget: "30", cosign: "10" }),
      s.post("/owner/limits", { name: "agent-3", budget: "30; rm -rf /", cosign: "10" }),
      s.post("/owner/limits", { name: "agent-3", budget: "5000", cosign: "10" }),
      s.post("/owner/limits", { name: "agent-3", budget: "0", cosign: "0" }),
      s.post("/owner/limits", { name: "agent-3", budget: "10", cosign: "20" }),
      s.post("/owner/freeze", undefined, "https://example.com"),
      s.post("/owner/freeze", undefined, ""),
    ]);
    expect(refusals.map((r) => r.status)).toEqual([404, 404, 400, 400, 400, 400, 400, 400, 403, 403]);
    expect(s.runs).toEqual([]);
  });

  it("runs one action at a time", async () => {
    const s = await start();
    const first = await s.post("/owner/freeze");
    const second = await s.post("/owner/unfreeze");
    expect([first.status, second.status]).toEqual([202, 409]);
    expect(s.runs).toEqual([["freeze"]]);
  });

  it("reports the command's output and result, withholding a phrase-shaped line", async () => {
    const phrase = "abandon ability able about above absent absorb abstract absurd abuse access accident";
    const s = await start(["  owner co-signed refill 86d47b79: ab12", `OWNER_MNEMONIC=${phrase}`], 1);
    const { id } = await (await s.post(`/owner/cosign/${ID}`)).json();
    s.release();
    await new Promise((r) => setTimeout(r, 20));
    const job = await s.job(id);
    expect(job.state).toBe("failed");
    expect(job.log).toEqual(["  owner co-signed refill 86d47b79: ab12", "[line withheld]"]);
  });
});
