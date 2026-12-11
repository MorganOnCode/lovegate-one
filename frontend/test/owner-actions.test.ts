import { describe, expect, it, vi } from "vitest";

import { ownerActions } from "../src/owner-actions";

// The hosted console's owner actions (src/owner-actions.ts). While an owner
// action's outcome is unknown, no second one is sent: across a reload, after
// a job that stopped for a reason other than a refusal before signing, and at
// the moment of sending, after whatever check came before it; one tab never
// replaces or removes another's saved press; a browser whose site storage is
// off sends nothing; and a job that confirmed a step stays locked whatever its
// last line says.

const JOB = "9b1d4c07e2a85f36";
const COSIGN = "c6eddfe0f627fb9961995024a206112d898ac536171acc6e79ea9485d27ab1f9";
// The fleet the page's deployment record names: its network and seed output.
const FLEET = "preprod:7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b#1";

/** The browser's site storage, kept between loads of the page and shared by its tabs. */
function siteStorage() {
  const kept = new Map<string, string>();
  return {
    kept,
    get length() {
      return kept.size;
    },
    key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  };
}

/** Site storage a browser refuses: every use throws, as localStorage does with storage off. */
const refused = () => {
  throw new DOMException("The operation is insecure.", "SecurityError");
};

type Call = { method: string; url: string; requestId?: string; fleet?: string; after?: string; storedAtSend?: string };

/** One load of the page against a server answering `answer`; it records every request and what the page had saved when it went. */
function page(
  storage: ReturnType<typeof siteStorage> | (() => never),
  answer: (c: Call) => Response | Promise<Response>,
  signer: { ready: boolean; fleet: string; latest?: string; shown?: string | null } = { ready: true, fleet: FLEET },
  wait: (ms: number) => Promise<void> = async () => {},
) {
  const calls: Call[] = [];
  const said: string[] = [];
  const recoveries: { text: string; ack: boolean; retry: () => void }[] = [];
  let resolved = 0;
  const owner = ownerActions({
    fetch: async (input, init) => {
      const c: Call = {
        method: init?.method ?? "GET",
        url: String(input),
        requestId: (init?.headers as Record<string, string> | undefined)?.["x-owner-request"],
        fleet: (init?.headers as Record<string, string> | undefined)?.["x-owner-fleet"],
        after: (init?.headers as Record<string, string> | undefined)?.["x-owner-after"],
        storedAtSend: typeof storage === "function" ? "" : [...storage.kept.keys()].join(),
      };
      calls.push(c);
      return answer(c);
    },
    storage: typeof storage === "function" ? storage : () => storage,
    signerReady: (fleet) => signer.ready && (fleet === undefined || fleet === signer.fleet),
    signerLatest: () => signer.latest ?? null,
    offReason: () => "Owner actions are off.",
    // The page shows the signer's fleet unless `shown` names another, or none.
    ackFleet: () => (signer.ready && (signer.shown === undefined ? signer.fleet : signer.shown) === signer.fleet ? signer.fleet : null),
    wait,
    ui: {
      say: (t) => void said.push(t),
      recovery: (text, retry, ack) => void recoveries.push({ text, ack, retry }),
      resolved: () => void resolved++,
      lock: () => {},
      refresh: async () => {},
    },
  });
  return { owner, calls, said, recoveries, resolved: () => resolved };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST");

describe("an owner press whose answer was lost", () => {
  it("is found again by its request id after a reload, and nothing is sent twice", async () => {
    const storage = siteStorage();
    // First load: the POST reaches the server, which starts the job, but the
    // answer is lost and the lookup gets no answer either.
    const first = page(storage, () => Promise.reject(new TypeError("Failed to fetch")));
    let released = false;
    await first.owner.run("/freeze", undefined, () => (released = true), FLEET);
    const [sent] = posts(first.calls);
    expect(sent!.url).toBe("/api/owner/freeze");
    // The press was saved before it went, under the id it went with.
    expect(sent!.storedAtSend).toContain(sent!.requestId!);
    expect(released).toBe(false);
    expect(first.owner.unresolved).toBe('the "freeze" press');

    // Reload: owner actions are off before anything is drawn, and the lookup
    // asks for the same request id, read-only.
    const finished = { id: JOB, request: sent!.requestId, action: "freeze", state: "done", log: ["fleet frozen (apply): " + COSIGN] };
    const second = page(storage, (c) => (c.url === `/api/owner/requests/${sent!.requestId}` ? json(200, finished) : json(500, {})));
    const lookup = second.owner.resume();
    expect(second.owner.ready()).toBe(false);
    expect(second.calls).toEqual([]);
    await lookup!();
    expect(second.calls.map((c) => `${c.method} ${c.url}`)).toEqual([`GET /api/owner/requests/${sent!.requestId}`]);
    // The job's outcome is known: owner actions are back on and the saved press is gone.
    expect(second.owner.ready()).toBe(true);
    expect(storage.kept.size).toBe(0);

    // A third load has nothing to look up.
    expect(page(storage, () => json(500, {})).owner.resume()).toBeNull();
  });

  it("stays off after a reload while the server keeps no record of it, until the operator has checked the chain", async () => {
    const storage = siteStorage();
    const first = page(storage, () => Promise.reject(new TypeError("Failed to fetch")));
    await first.owner.run("/unfreeze", undefined, () => {}, FLEET);
    // The signer kept no record of the press and holds no job.
    const second = page(storage, (c) => (c.url === "/api/owner/info" ? json(200, { fleet: FLEET, unresolved: null }) : json(404, { error: "no such request" })));
    await second.owner.resume()!();
    expect(second.owner.ready()).toBe(false);
    expect(second.recoveries.at(-1)!.ack).toBe(true);
    expect(await second.owner.acknowledge()).toBe(true);
    expect(second.owner.ready()).toBe(true);
    expect(storage.kept.size).toBe(0);
    expect(posts(second.calls)).toEqual([]);
  });

  it("stays off, its press kept, after a reload onto a page and signer of another fleet than the press was sent for", async () => {
    const storage = siteStorage();
    const first = page(storage, () => Promise.reject(new TypeError("Failed to fetch")));
    await first.owner.run("/unfreeze", undefined, () => {}, FLEET);
    // A redeploy: the reloaded page and the signer both show the new fleet.
    const NEW = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    const second = page(storage, (c) => (c.url === "/api/owner/info" ? json(200, { fleet: NEW, unresolved: null }) : json(404, { error: "no such request" })), { ready: true, fleet: NEW });
    await second.owner.resume()!();
    expect(second.recoveries.at(-1)).toMatchObject({ ack: false });
    expect(await second.owner.acknowledge()).toBe(false);
    expect(second.owner.ready()).toBe(false);
    expect(storage.kept.size).toBe(1);
  });

  it("moves the lock to the job the signer holds, read before the press's lookup found no record", async () => {
    const storage = siteStorage();
    const first = page(storage, () => Promise.reject(new TypeError("Failed to fetch")));
    await first.owner.run("/unfreeze", undefined, () => {}, FLEET);
    const second = page(storage, (c) =>
      c.url === "/api/owner/info" ? json(200, { fleet: FLEET, unresolved: JOB, unresolvedFleet: FLEET }) : json(404, { error: "no such request" }),
    );
    const lookup = second.owner.resume()!;
    // The page reads the signer before the lookup runs: it holds a job.
    second.owner.held(JOB, FLEET);
    await lookup();
    expect(await second.owner.acknowledge()).toBe(false);
    expect(second.owner.ready()).toBe(false);
    expect(second.recoveries.at(-1)!.text).toContain(`job ${JOB}`);
    // The press itself is let go; the signer's job holds the lock now.
    expect(storage.kept.size).toBe(0);
  });

  it("keeps the press's lookup as Check again when the acknowledgment is refused", async () => {
    const storage = siteStorage();
    const first = page(storage, () => Promise.reject(new TypeError("Failed to fetch")));
    await first.owner.run("/unfreeze", undefined, () => {}, FLEET);
    const requestId = [...storage.kept.keys()][0]!.split(":")[1]!;
    const second = page(storage, (c) => (c.url === "/api/owner/info" ? new Response("{}", { status: 503 }) : json(404, { error: "no such request" })));
    await second.owner.resume()!();
    expect(await second.owner.acknowledge()).toBe(false);
    const asked = second.calls.length;
    second.recoveries.at(-1)!.retry();
    await vi.waitFor(() => expect(second.calls.length).toBeGreaterThan(asked));
    expect(second.calls.at(-1)).toMatchObject({ method: "GET", url: `/api/owner/requests/${requestId}` });
  });

  it("stays off, its press kept, when the page that found no record shows another fleet than the signer acts on", async () => {
    const storage = siteStorage();
    const first = page(storage, () => Promise.reject(new TypeError("Failed to fetch")));
    await first.owner.run("/unfreeze", undefined, () => {}, FLEET);
    const signer = { ready: true, fleet: FLEET, shown: FLEET as string | null };
    const second = page(storage, () => json(404, { error: "no such request" }), signer);
    await second.owner.resume()!();
    signer.shown = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    expect(await second.owner.acknowledge()).toBe(false);
    expect(second.owner.ready()).toBe(false);
    expect(second.recoveries.at(-1)).toMatchObject({ ack: false });
    expect(storage.kept.size).toBe(1);
  });
});

describe("an owner job that ends failed", () => {
  /** Run one co-sign whose job ends with `last`, the signer's receipt line. */
  async function cosignEndingWith(last: string) {
    const storage = siteStorage();
    const p = page(storage, (c) =>
      c.method === "POST"
        ? json(202, { id: JOB, request: c.requestId, action: "cosign", state: "running", log: [] })
        : json(200, { id: JOB, action: "cosign", state: "failed", log: [last] }),
    );
    let released = false;
    await p.owner.run(`/cosign/${COSIGN}`, undefined, () => (released = true), FLEET);
    return { ...p, storage, released };
  }

  it("keeps owner actions off when it may have submitted", async () => {
    const p = await cosignEndingWith(
      "failed: it stopped, and a transaction may already be submitted: refresh and check the fleet, the queue and the vault on chain before acting again",
    );
    expect(p.owner.ready()).toBe(false);
    expect(p.recoveries.at(-1)!.ack).toBe(true);
    expect(p.storage.kept.size).toBe(1);
    // A second press sends nothing.
    await p.owner.run("/freeze", undefined, () => {}, FLEET);
    expect(posts(p.calls)).toHaveLength(1);
  });

  it("reads the server's record of the press again when the operator checks again, and sends nothing", async () => {
    const p = await cosignEndingWith(
      "failed: it stopped, and a transaction may already be submitted: refresh and check the fleet, the queue and the vault on chain before acting again",
    );
    const before = p.calls.length;
    p.recoveries.at(-1)!.retry();
    await new Promise((r) => setTimeout(r, 0));
    const [saved] = [...p.storage.kept.keys()];
    expect(p.calls.slice(before).map((c) => [c.method, c.url])).toEqual([["GET", `/api/owner/requests/${saved!.split(":")[1]}`]]);
    expect(p.owner.ready()).toBe(false);
  });

  it("keeps owner actions off when the provider was over its limit after the submit", async () => {
    const p = await cosignEndingWith(
      `failed: it submitted transaction ${COSIGN}, but the provider was over its limit and the chain does not show it yet: outcome unknown, so check that hash before acting again`,
    );
    expect(p.owner.ready()).toBe(false);
  });

  it("turns owner actions back on when the signer refused before signing", async () => {
    const p = await cosignEndingWith("failed: refused before signing: the request does not match its transaction or has expired");
    expect(p.owner.ready()).toBe(true);
    expect(p.recoveries).toEqual([]);
    expect(p.storage.kept.size).toBe(0);
  });
});

describe("an owner action checked before it is sent", () => {
  it("sends nothing when another action became unresolved during the check", async () => {
    const storage = siteStorage();
    let answer: (c: Call) => Response | Promise<Response> = () => json(500, {});
    const p = page(storage, (c) => answer(c));
    // The co-sign's own check is under way (the page reads the request and
    // the chain), and meanwhile a freeze's answer and lookup are lost.
    let checked!: () => void;
    const check = new Promise<void>((r) => (checked = r));
    const cosign = check.then(() => p.owner.run(`/cosign/${COSIGN}`, undefined, () => {}, FLEET));
    answer = () => Promise.reject(new TypeError("Failed to fetch"));
    await p.owner.run("/freeze", undefined, () => {}, FLEET);
    checked();
    await cosign;
    expect(posts(p.calls).map((c) => c.url)).toEqual(["/api/owner/freeze"]);
    expect(p.said.at(-1)).toBe("Owner actions are off.");
  });

  it("sends nothing when the signer stopped answering for this deployment during the check", async () => {
    const signer = { ready: true, fleet: FLEET };
    const p = page(siteStorage(), () => json(500, {}), signer);
    signer.ready = false;
    let released = false;
    await p.owner.run(`/cosign/${COSIGN}`, undefined, () => (released = true), FLEET);
    expect(p.calls).toEqual([]);
    expect(released).toBe(false);
  });

  it("sends nothing from a control drawn for another fleet than the signer now acts on, and names its fleet when it sends", async () => {
    // A refresh read a
    // signer acting on a redeployed fleet before the old controls were replaced.
    const signer = { ready: true, fleet: FLEET };
    const p = page(siteStorage(), () => json(202, { id: JOB, action: "freeze the fleet", state: "done", log: [] }), signer);
    signer.fleet = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    await p.owner.run("/freeze", undefined, () => {}, FLEET);
    expect(p.calls).toEqual([]);
    // The page says why, and the control stays off.
    expect(p.said.at(-1)).toBe("Not sent: this control was drawn for another fleet than the server's signer acts on now. Refresh the page and check the fleet before pressing again.");
    await p.owner.run("/freeze", undefined, () => {}, signer.fleet);
    expect(posts(p.calls).map((c) => c.fleet)).toEqual([signer.fleet]);
  });
});

describe("two tabs of the hosted console", () => {
  it("never send a second action while one tab's press is unresolved, nor remove that press", async () => {
    const storage = siteStorage();
    // Both tabs open; the first tab's freeze loses its answer and its lookup.
    const first = page(storage, () => Promise.reject(new TypeError("Failed to fetch")));
    const second = page(storage, (c) => (c.method === "POST" ? json(409, { error: "busy: freeze the fleet" }) : json(404, { error: "no such request" })));
    await first.owner.run("/freeze", undefined, () => {}, FLEET);
    const [saved] = [...storage.kept.keys()];
    // The second tab's press sends nothing: it looks the first tab's press up, read-only.
    await second.owner.run(`/cosign/${COSIGN}`, undefined, () => {}, FLEET);
    expect(posts(second.calls)).toEqual([]);
    expect(second.calls.map((c) => c.url)).toEqual([`/api/owner/requests/${saved!.split(":")[1]}`]);
    expect(second.owner.ready()).toBe(false);
    // A reload of the first tab still finds its press.
    expect(page(storage, () => json(500, {})).owner.resume()).not.toBeNull();
  });
});

describe("two tabs pressing at the same moment", () => {
  it("send one owner action when both press on the same reading of the signer, before either press reaches the other tab", async () => {
    // Neither tab's site
    // storage shows the other's press when it presses. The signer runs a
    // press only when it names the latest job (owner-signer.ts): of two made
    // on the same reading, the first runs and the second is refused.
    let latest = "none";
    const accepted: Call[] = [];
    const signer = (c: Call) => {
      if (c.method !== "POST") return json(404, { error: "no such request" });
      if (c.after !== latest) return json(409, { error: "another owner action started since this page last read the signer; refresh the page and check it before acting" });
      latest = JOB;
      accepted.push(c);
      return json(202, { id: JOB, action: "an owner action", state: "running", log: [] });
    };
    const [one, two] = [siteStorage(), siteStorage()];
    const first = page(one, signer);
    const second = page(two, signer);
    await Promise.all([first.owner.run("/freeze", undefined, () => {}, FLEET), second.owner.run(`/cosign/${COSIGN}`, undefined, () => {}, FLEET)]);
    expect(accepted.map((c) => c.after)).toEqual(["none"]);
    expect(posts(first.calls).concat(posts(second.calls))).toHaveLength(2);
    expect(second.said.at(-1)).toBe("Not started: another owner action started since this page last read the signer; refresh the page and check it before acting");
    // The refused press is forgotten; the one the signer took is kept until its outcome is known.
    expect(two.kept.size).toBe(0);
    expect(one.kept.size).toBe(1);
  });
});

describe("a press the signer refuses for an earlier action of unknown outcome", () => {
  it("follows that action read-only, keeps owner actions off, and tells the signer once the operator checked the chain", async () => {
    // Another tab's freeze failed after it may have submitted; this tab never
    // saw that tab's saved press, but read the signer after the failure.
    const storage = siteStorage();
    const p = page(storage, (c) =>
      c.method === "POST" && c.url === `/api/owner/cosign/${COSIGN}`
        ? json(409, { error: `the outcome of "freeze the fleet" (job ${JOB}) is not known yet`, unresolved: JOB })
        : c.method === "POST"
          ? json(200, { acknowledged: JOB })
          : json(200, { id: JOB, action: "freeze the fleet", state: "failed", log: ["failed: it stopped, and a transaction may already be submitted"] }),
    );
    await p.owner.run(`/cosign/${COSIGN}`, undefined, () => {}, FLEET);
    expect(p.calls.map((c) => [c.method, c.url])).toEqual([
      ["POST", `/api/owner/cosign/${COSIGN}`],
      ["GET", `/api/owner/jobs/${JOB}`],
    ]);
    expect(p.owner.ready()).toBe(false);
    expect(p.recoveries.at(-1)!.ack).toBe(true);
    expect(storage.kept.size).toBe(0);
    expect(await p.owner.acknowledge()).toBe(true);
    expect(p.calls.at(-1)).toMatchObject({ method: "POST", url: `/api/owner/acknowledge/${JOB}` });
    expect(p.owner.ready()).toBe(true);
  });
});

describe("a page loaded while the signer holds an action of unknown outcome", () => {
  it("keeps owner actions off before any press, sends nothing, and its check reads that job", async () => {
    // This page has no saved press: another tab, or a browser whose storage
    // was cleared, pressed it. The signer's info names the job it holds.
    const storage = siteStorage();
    const p = page(storage, () =>
      json(200, { id: JOB, action: "freeze the fleet", state: "failed", log: ["failed: it stopped, and a transaction may already be submitted"] }),
    );
    p.owner.held(JOB);
    expect(p.owner.ready()).toBe(false);
    expect(p.recoveries.at(-1)).toMatchObject({ ack: true });
    expect(p.recoveries.at(-1)!.text).toContain(`job ${JOB}`);
    await p.owner.run("/freeze", undefined, () => {}, FLEET);
    expect(p.calls).toEqual([]);
    expect(p.said.at(-1)).toBe("Owner actions are off.");
    p.recoveries.at(-1)!.retry();
    await vi.waitFor(() => expect(p.calls.map((c) => [c.method, c.url])).toEqual([["GET", `/api/owner/jobs/${JOB}`]]));
  });
});

describe("the operator's word that the chain was checked", () => {
  /** A page whose freeze failed after it may have submitted, against a signer whose acknowledgment answers `ack`. */
  async function failedFreeze(ack: () => Response | Promise<Response>, info: unknown, signer: { ready: boolean; fleet: string; shown?: string | null } = { ready: true, fleet: FLEET }) {
    const storage = siteStorage();
    const p = page(
      storage,
      (c) =>
      c.method === "POST" && c.url === "/api/owner/freeze"
        ? json(202, { id: JOB, action: "freeze the fleet", state: "running", log: [] })
        : c.method === "POST"
          ? ack()
          : c.url === "/api/owner/info"
            ? info instanceof Response
              ? info
              : json(200, info)
            : json(200, { id: JOB, action: "freeze the fleet", state: "failed", log: ["failed: it stopped, and a transaction may already be submitted"] }),
      signer,
    );
    await p.owner.run("/freeze", undefined, () => {}, FLEET);
    expect(p.owner.ready()).toBe(false);
    return { p, storage };
  }

  it("turns owner actions back on once the signer confirms it let the job go", async () => {
    const { p, storage } = await failedFreeze(() => json(200, { acknowledged: JOB }), { fleet: FLEET, unresolved: null });
    expect(await p.owner.acknowledge()).toBe(true);
    // It names the fleet the page shows, which the signer checks the job ran for.
    expect(p.calls.at(-1)).toMatchObject({ method: "POST", url: `/api/owner/acknowledge/${JOB}`, fleet: FLEET });
    expect(p.owner.ready()).toBe(true);
    expect(storage.kept.size).toBe(0);
  });

  it("keeps owner actions off and the press saved when the signer's answer is lost", async () => {
    const { p, storage } = await failedFreeze(() => {
      throw new TypeError("Failed to fetch");
    }, { fleet: FLEET, unresolved: JOB });
    expect(await p.owner.acknowledge()).toBe(false);
    expect(p.owner.ready()).toBe(false);
    expect(p.recoveries.at(-1)).toMatchObject({ ack: true });
    expect(p.recoveries.at(-1)!.text).toContain("Owner actions stay off");
    expect(storage.kept.size).toBe(1);
  });

  it("keeps owner actions off when the signer refuses and still holds the job", async () => {
    const { p, storage } = await failedFreeze(() => json(500, { error: "busy" }), { fleet: FLEET, unresolved: JOB });
    expect(await p.owner.acknowledge()).toBe(false);
    expect(p.owner.ready()).toBe(false);
    expect(storage.kept.size).toBe(1);
  });

  it("turns owner actions back on when the signer no longer holds the job, as after another tab's acknowledgment", async () => {
    const { p, storage } = await failedFreeze(() => json(404, { error: "no action of unknown outcome has that job id" }), { fleet: FLEET, unresolved: null });
    expect(await p.owner.acknowledge()).toBe(true);
    expect(p.owner.ready()).toBe(true);
    expect(storage.kept.size).toBe(0);
  });

  it("keeps owner actions off and shows the job the signer holds now, when another tab let this one go and a later action is held", async () => {
    const later = "4e2a9c1d07b3f568";
    const { p, storage } = await failedFreeze(() => json(404, { error: "no action of unknown outcome has that job id" }), { fleet: FLEET, unresolved: later });
    expect(await p.owner.acknowledge()).toBe(false);
    expect(p.owner.ready()).toBe(false);
    expect(p.recoveries.at(-1)).toMatchObject({ ack: true });
    expect(p.recoveries.at(-1)!.text).toContain(`job ${later}`);
    // This page's own press was let go by the signer.
    expect(storage.kept.size).toBe(0);
  });

  it("sends no acknowledgment, and offers none, from a page that shows another fleet than the signer acts on", async () => {
    const signer = { ready: true, fleet: FLEET, shown: FLEET as string | null };
    const { p, storage } = await failedFreeze(() => json(200, { acknowledged: JOB }), { fleet: FLEET, unresolved: null }, signer);
    expect(p.recoveries.at(-1)).toMatchObject({ ack: true });
    // A refresh drew another fleet's readings before the press.
    signer.shown = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    const sent = p.calls.length;
    expect(await p.owner.acknowledge()).toBe(false);
    expect(p.calls.length).toBe(sent);
    expect(p.recoveries.at(-1)).toMatchObject({ ack: false });
    expect(p.owner.ready()).toBe(false);
    expect(storage.kept.size).toBe(1);
  });

  it("keeps owner actions off, the press saved, when the signer's read without a receipt is of another fleet", async () => {
    // The signer was replaced by one acting on a new fleet since this page last read it.
    const NEW = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    // The page shows this fleet; its last reading of the signer named it too.
    const signer = { ready: true, fleet: FLEET, shown: FLEET as string | null };
    const { p, storage } = await failedFreeze(() => json(404, { error: "no action of unknown outcome has that job id" }), { fleet: NEW, unresolved: null }, signer);
    // A reading of the signer the page started before this acknowledgment.
    const before = p.owner.signerReading();
    expect(await p.owner.acknowledge()).toBe(false);
    expect(p.owner.ready()).toBe(false);
    expect(p.recoveries.at(-1)!.text).toContain("the signer now acts on another fleet");
    expect(storage.kept.size).toBe(1);
    // The page's last reading of the signer still names this fleet, but the
    // line is read-only: Check again stays and reads, sending nothing, and a
    // second acknowledgment sends no POST.
    expect(p.recoveries.at(-1)).toMatchObject({ ack: false });
    const sent = posts(p.calls).length;
    const reads = p.calls.length;
    const lines = p.recoveries.length;
    p.recoveries.at(-1)!.retry();
    await vi.waitFor(() => expect(p.recoveries.length).toBeGreaterThan(lines));
    expect(p.calls.length).toBeGreaterThan(reads);
    expect(p.recoveries.at(-1)).toMatchObject({ ack: false });
    expect(await p.owner.acknowledge()).toBe(false);
    expect(posts(p.calls).length).toBe(sent);
    // The reading started before the acknowledgment's lands naming this fleet: it is not fresh.
    before(() => (signer.fleet = FLEET));
    expect(p.recoveries.at(-1)).toMatchObject({ ack: false });
    // Two later readings answering in the order they started: this fleet,
    // which offers the acknowledgment, then the replacement's, which takes it away.
    const first = p.owner.signerReading();
    const second = p.owner.signerReading();
    first(() => (signer.fleet = FLEET));
    expect(p.recoveries.at(-1)).toMatchObject({ ack: true });
    second(() => (signer.fleet = NEW));
    expect(p.recoveries.at(-1)).toMatchObject({ ack: false });
    // Two readings answering out of order: the newer names the replacement's
    // fleet, then the older's answer naming this fleet is dropped.
    const older = p.owner.signerReading();
    const newer = p.owner.signerReading();
    newer(() => (signer.fleet = NEW));
    older(() => (signer.fleet = FLEET));
    expect(signer.fleet).toBe(NEW);
    expect(p.recoveries.at(-1)).toMatchObject({ ack: false });
    expect(await p.owner.acknowledge()).toBe(false);
    expect(posts(p.calls).length).toBe(sent);
    // A reading started after them, naming this fleet again, offers it.
    p.owner.signerReading()(() => (signer.fleet = FLEET));
    expect(p.recoveries.at(-1)).toMatchObject({ ack: true });
  });

  it("keeps owner actions off when the signer's success names no release of this job", async () => {
    const { p, storage } = await failedFreeze(() => json(200, {}), { fleet: FLEET, unresolved: JOB });
    expect(await p.owner.acknowledge()).toBe(false);
    expect(p.owner.ready()).toBe(false);
    expect(storage.kept.size).toBe(1);
  });

  it("keeps owner actions off when, after a refusal, the signer's hold cannot be read or names no valid job", async () => {
    // The failed read's body says no hold: only its status keeps the lock.
    const failedRead = new Response(JSON.stringify({ fleet: FLEET, unresolved: null }), { status: 500, headers: { "content-type": "application/json" } });
    for (const info of [failedRead, { fleet: FLEET, unresolved: "not a job" }, { fleet: FLEET }]) {
      const { p, storage } = await failedFreeze(() => json(404, { error: "no action of unknown outcome has that job id" }), info);
      expect(await p.owner.acknowledge()).toBe(false);
      expect(p.owner.ready()).toBe(false);
      expect(storage.kept.size).toBe(1);
    }
  });
});

describe("a hold the signer reports while the page shows another fleet than the signer acts on", () => {
  const OTHER = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
  it("is shown read-only, and offers the acknowledgment once the page draws the signer's fleet", async () => {
    const signer = { ready: true, fleet: FLEET, shown: OTHER as string | null };
    const p = page(siteStorage(), () => json(200, {}), signer);
    p.owner.held(JOB);
    expect(p.owner.ready()).toBe(false);
    expect(p.recoveries.at(-1)).toMatchObject({ ack: false });
    signer.shown = FLEET;
    p.owner.redraw();
    expect(p.recoveries.at(-1)).toMatchObject({ ack: true });
  });

  it("stays read-only after Check again finds the job failed", async () => {
    const p = page(
      siteStorage(),
      () => json(200, { id: JOB, action: "freeze the fleet", state: "failed", log: ["failed: it stopped, and a transaction may already be submitted"] }),
      { ready: true, fleet: FLEET, shown: OTHER },
    );
    p.owner.held(JOB);
    const shown = p.recoveries.length;
    p.recoveries.at(-1)!.retry();
    await vi.waitFor(() => expect(p.recoveries.length).toBeGreaterThan(shown));
    expect(p.recoveries.at(-1)).toMatchObject({ ack: false });
    expect(p.owner.ready()).toBe(false);
  });
});

describe("a hold whose job ran for another fleet than the signer acts on now", () => {
  const OLD = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
  it("is shown read-only on a page showing the signer's new fleet, and no acknowledgment is sent", async () => {
    // The fleet was redeployed after the job failed; the page shows the new fleet.
    const p = page(siteStorage(), () => json(200, { acknowledged: JOB }));
    p.owner.held(JOB, OLD);
    expect(p.recoveries.at(-1)).toMatchObject({ ack: false });
    expect(await p.owner.acknowledge()).toBe(false);
    expect(p.calls).toEqual([]);
    expect(p.owner.ready()).toBe(false);
  });

  it("stays read-only when Check again reads the job and the signer names the fleet it ran for", async () => {
    const p = page(siteStorage(), () =>
      json(200, { id: JOB, action: "freeze the fleet", fleet: OLD, state: "failed", log: ["failed: it stopped, and a transaction may already be submitted"] }),
    );
    p.owner.held(JOB);
    expect(p.recoveries.at(-1)).toMatchObject({ ack: true });
    const shown = p.recoveries.length;
    p.recoveries.at(-1)!.retry();
    await vi.waitFor(() => expect(p.recoveries.length).toBeGreaterThan(shown));
    expect(p.recoveries.at(-1)).toMatchObject({ ack: false });
  });

  it("offers the acknowledgment for a job that ran for the fleet the page shows", () => {
    const p = page(siteStorage(), () => json(200, {}));
    p.owner.held(JOB, FLEET);
    expect(p.recoveries.at(-1)).toMatchObject({ ack: true });
  });
});

describe("a recovery line while a read or an acknowledgment is in flight", () => {
  const OTHER = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
  /** A server whose answers wait until the test lets each one go. */
  function held() {
    const waiting: (() => void)[] = [];
    const answer = (r: Response) => new Promise<Response>((resolve) => waiting.push(() => resolve(r)));
    return { waiting, answer };
  }

  it("is not drawn again during Check again's lookup, though the page now may acknowledge", async () => {
    const storage = siteStorage();
    const first = page(storage, () => Promise.reject(new TypeError("Failed to fetch")));
    await first.owner.run("/unfreeze", undefined, () => {}, FLEET);
    const server = held();
    const signer = { ready: true, fleet: FLEET, shown: OTHER as string | null };
    const p = page(storage, () => server.answer(json(404, { error: "no such request" })), signer);
    const lookup = p.owner.resume()!();
    server.waiting.shift()!();
    await lookup;
    expect(p.recoveries.at(-1)).toMatchObject({ ack: false });
    p.recoveries.at(-1)!.retry();
    await vi.waitFor(() => expect(server.waiting.length).toBe(1));
    signer.shown = FLEET;
    const drawn = p.recoveries.length;
    p.owner.redraw();
    expect(p.recoveries.length).toBe(drawn);
    server.waiting.shift()!();
    await vi.waitFor(() => expect(p.recoveries.length).toBe(drawn + 1));
    expect(p.recoveries.at(-1)).toMatchObject({ ack: true });
  });

  it("is not drawn again while Check again's answer is still being read", async () => {
    const storage = siteStorage();
    const first = page(storage, () => Promise.reject(new TypeError("Failed to fetch")));
    await first.owner.run("/unfreeze", undefined, () => {}, FLEET);
    const signer = { ready: true, fleet: FLEET, shown: OTHER as string | null };
    let lookups = 0;
    let body!: (job: unknown) => void;
    const p = page(
      storage,
      () => {
        if (lookups++ === 0) return json(404, { error: "no such request" });
        // Its headers arrive; its body has not been read yet.
        return { ok: true, status: 200, json: () => new Promise((r) => (body = r)) } as unknown as Response;
      },
      signer,
    );
    await p.owner.resume()!();
    p.recoveries.at(-1)!.retry();
    await vi.waitFor(() => expect(body).toBeDefined());
    signer.shown = FLEET;
    const drawn = p.recoveries.length;
    p.owner.redraw();
    expect(p.recoveries.length).toBe(drawn);
    body({ id: JOB, action: "unfreeze the fleet", fleet: FLEET, state: "failed", log: ["failed: it stopped, and a transaction may already be submitted"] });
    await vi.waitFor(() => expect(p.recoveries.length).toBe(drawn + 1));
    expect(p.recoveries.at(-1)!.text).toContain(`job ${JOB}`);
  });

  it("is not drawn again while the acknowledgment waits for the signer", async () => {
    const server = held();
    const signer = { ready: true, fleet: FLEET, shown: FLEET as string | null };
    const p = page(siteStorage(), () => server.answer(json(200, { acknowledged: JOB })), signer);
    p.owner.held(JOB, FLEET);
    const done = p.owner.acknowledge();
    await vi.waitFor(() => expect(server.waiting.length).toBe(1));
    signer.shown = OTHER;
    const drawn = p.recoveries.length;
    p.owner.redraw();
    expect(p.recoveries.length).toBe(drawn);
    server.waiting.shift()!();
    expect(await done).toBe(true);
    expect(p.owner.ready()).toBe(true);
  });
});

describe("an accepted press whose job the signer loses before naming its fleet", () => {
  it("keeps the press's fleet, so checking another fleet's chain does not let it go", async () => {
    const storage = siteStorage();
    const NEW = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    const signer = { ready: true, fleet: FLEET };
    // The signer took the press, then restarted: the job's first read finds no record.
    const p = page(
      storage,
      (c) => (c.method === "POST" ? json(202, { id: JOB, action: "freeze the fleet", state: "running", log: [] }) : json(404, { error: "no such job" })),
      signer,
    );
    await p.owner.run("/freeze", undefined, () => {}, FLEET);
    expect(p.recoveries.at(-1)).toMatchObject({ ack: true });
    // A redeploy: the signer and the page now show the new fleet.
    signer.fleet = NEW;
    p.owner.redraw();
    expect(p.recoveries.at(-1)).toMatchObject({ ack: false });
    const sent = p.calls.length;
    expect(await p.owner.acknowledge()).toBe(false);
    expect(p.calls.length).toBe(sent);
    expect(storage.kept.size).toBe(1);
  });
});

describe("a browser with site storage off", () => {
  it("resumes no earlier press, sends no owner action and gives the control back", async () => {
    const p = page(refused, () => json(202, { id: JOB, state: "running" }));
    expect(p.owner.resume()).toBeNull();
    let released = false;
    await p.owner.run("/freeze", undefined, () => (released = true), FLEET);
    expect(p.calls).toEqual([]);
    expect(released).toBe(true);
  });
});

describe("an owner job that confirmed a step before it failed", () => {
  it("stays locked though its last line is a refusal before signing", async () => {
    const storage = siteStorage();
    const p = page(storage, (c) =>
      c.method === "POST"
        ? json(202, { id: JOB, action: "freeze the fleet", state: "running", log: [] })
        : json(200, {
            id: JOB,
            action: "freeze the fleet",
            state: "failed",
            log: [`fleet frozen (propose): ${COSIGN}`, "failed: refused before signing: the request does not match its transaction or has expired"],
          }),
    );
    await p.owner.run("/freeze", undefined, () => {}, FLEET);
    expect(p.owner.ready()).toBe(false);
    expect(storage.kept.size).toBe(1);
  });
});
