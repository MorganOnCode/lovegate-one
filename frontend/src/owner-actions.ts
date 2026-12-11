import { stoppedBeforeSigning } from "agentic-defi-off-chain";

// The hosted demo's owner actions (co-sign, freeze, unfreeze, limits), sent to
// the server's owner signer and followed until their outcome is known. While
// an action's outcome is unknown, every owner action stays off, across
// refreshes and reloads, so no second signature is invited while the first
// may have gone through; the page's readings go on.

export type OwnerJob = { id?: string; request?: string; action?: string; fleet?: string; state?: string; log?: string[]; error?: string; unresolved?: string };

export type OwnerUi = {
  say: (text: string) => void;
  /** Show what is known of an action of unknown outcome, a read-only check, and, with `ack`, the operator's word that the chain was checked. */
  recovery: (text: string, retry: () => void, ack: boolean) => void;
  /** The action's outcome is known: the recovery line goes. */
  resolved: () => void;
  /** Disable every owner control already drawn. */
  lock: () => void;
  refresh: () => Promise<void>;
};

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

/**
 * Where the page keeps each owner POST it sent until its outcome is known,
 * one entry per request id, so a tab never overwrites or removes another
 * tab's: the key's tail is the id, the value the action and the fleet the
 * press was sent for, as JSON (an older entry holds the action alone).
 */
const SAVED = "devex-owner-request:";
const JOB_ID = /^[0-9a-f]{16}$/;

/** A saved owner press: its request id, its action and the fleet it was sent for, when known. */
type Press = { requestId: string; action: string; fleet?: string };

function pressOf(saved: string | null): { action: string; fleet?: string } {
  try {
    const p = JSON.parse(saved ?? "");
    if (typeof p?.action === "string") return { action: p.action, fleet: typeof p.fleet === "string" ? p.fleet : undefined };
  } catch {
    // an older entry: the action alone
  }
  return { action: saved ?? "owner action" };
}

export function ownerActions(deps: {
  fetch: typeof fetch;
  /** The browser's site storage, read only when an owner action needs it: a browser that refuses it still shows the readings. */
  storage: () => Store;
  ui: OwnerUi;
  /** Whether the server's signer answers and acts on the deployment this page shows, and, given one, on that fleet. */
  signerReady: (fleet?: string | null) => boolean;
  /** The latest job the signer named when this page last read it, or null before any. */
  signerLatest: () => string | null;
  /** Why owner actions are off, for a press while they are. */
  offReason: () => string;
  /**
   * The fleet of the readings this page shows, when the signer acts on that
   * fleet; null otherwise. Only then may the operator's word that the chain
   * was checked be offered and sent, and it names this fleet.
   */
  ackFleet: () => string | null;
  wait?: (ms: number) => Promise<void>;
}) {
  const { ui } = deps;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let unresolved: string | null = null;
  /** The saved request this page's lock is on, when it knows it. */
  let lockedOn: string | undefined;
  /** The signer's job that failed in a way that may follow a submit, which the signer holds until acknowledged. */
  let lockedJob: string | undefined;
  /** The read-only check the recovery line offers for the job the lock is on. */
  let lockedCheck: () => void = () => {};
  /** The fleet that job ran for, when the signer named it. */
  let lockedFleet: string | undefined;
  /** Reads or acknowledgments in flight: while any is, the recovery line is not drawn again from an older state. */
  let inFlight = 0;
  /** The recovery line as last shown, so it can be drawn again when the page's eligibility to acknowledge changes. */
  let line: { text: string; retry: () => void; ack: boolean; offered: boolean } | undefined;
  let running = false;
  /** Readings of the signer the page started (signerReading). */
  let reads = 0;
  /** The newest of those whose answer was published: an older answer landing after it is dropped. */
  let published = 0;
  /**
   * Set, to the readings started by then, when an acknowledgment's own read
   * found the signer acting on another fleet than the page's last reading of
   * it: that reading is stale, so no acknowledgment is offered or sent until
   * a reading started after it lands.
   */
  let staleSince: number | null = null;

  /** Every saved request of this browser's tabs, or "unreadable" when the storage cannot be read. */
  function outstanding(): Press[] | "unreadable" {
    try {
      const store = deps.storage();
      const found: Press[] = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        const requestId = k?.startsWith(SAVED) ? k.slice(SAVED.length) : "";
        if (/^[0-9a-f]{16}$/.test(requestId)) found.push({ requestId, ...pressOf(store.getItem(k!)) });
      }
      return found;
    } catch {
      return "unreadable";
    }
  }

  function save(requestId: string, action: string, fleet: string): boolean {
    try {
      deps.storage().setItem(SAVED + requestId, JSON.stringify({ action, fleet }));
      return true;
    } catch {
      return false;
    }
  }

  /** Forget one saved request; one that cannot be forgotten now is looked up again on a later press or load. */
  function forget(requestId: string | undefined): void {
    if (requestId === undefined) return;
    try {
      deps.storage().removeItem(SAVED + requestId);
    } catch {
      // kept: its lookup comes again
    }
  }

  function clear(requestId: string | undefined): void {
    line = undefined;
    lockedFleet = undefined;
    unresolved = null;
    lockedOn = undefined;
    lockedJob = undefined;
    ui.resolved();
    forget(requestId);
  }

  function markUnresolved(what: string, requestId?: string): void {
    unresolved = what;
    lockedOn = requestId;
    ui.lock();
  }

  /**
   * The fleet an acknowledgment may name now: the one this page shows, when
   * the signer acts on it and the held job, if its fleet is known, ran for
   * it; otherwise null, and the recovery line stays read-only.
   */
  function ackFleet(): string | null {
    const fleet = staleSince === null ? deps.ackFleet() : null;
    return fleet !== null && (lockedFleet === undefined || lockedFleet === fleet) ? fleet : null;
  }

  /**
   * Show the recovery line. `ack` says the outcome cannot be learned from
   * the signer; the acknowledgment is offered only then and only while the
   * page shows the fleet the signer acts on, so a line drawn for another
   * fleet stays read-only.
   */
  function show(text: string, retry: () => void, ack: boolean): void {
    const offered = ack && ackFleet() !== null;
    line = { text, retry, ack, offered };
    ui.recovery(text, retry, offered);
  }

  /**
   * Draw the recovery line again when the page's eligibility to give the
   * acknowledgment changed; never while a check of the job is running.
   */
  function redraw(): void {
    if (line && !running && inFlight === 0 && line.offered !== (line.ack && ackFleet() !== null)) show(line.text, line.retry, line.ack);
  }

  /** Poll a started job until it ends; an unreadable status leaves it to be checked again, never resent. */
  async function follow(job: OwnerJob, requestId: string | undefined): Promise<void> {
    running = true;
    try {
      while (job.state === "running") {
        // A re-check of an unresolved action says so on the recovery line instead.
        if (!unresolved) ui.say(`Server signing: ${job.action}… ${job.log?.at(-1) ?? ""}`);
        await wait(3000);
        const known = job;
        try {
          const res = await deps.fetch(`/api/owner/jobs/${job.id}`);
          if (res.status === 404) {
            markUnresolved(`"${job.action}" (job ${job.id})`, requestId);
            show(
              `The server keeps no record of "${job.action}" (job ${job.id}); it may have restarted, so whether it ran is unknown. Check the fleet, the queue and the vault on chain before pressing again.`,
              () => void follow(known, requestId),
              true,
            );
            return;
          }
          if (!res.ok) throw new Error(`status ${res.status}`);
          job = await res.json();
        } catch (err) {
          markUnresolved(`"${job.action}" (job ${job.id})`, requestId);
          show(
            `The status of "${job.action}" (job ${job.id}) could not be read (${(err as Error).message}); it may still finish. Do not start it again.`,
            () => void follow(known, requestId),
            false,
          );
          return;
        }
      }
      // Only a refusal the signer states before signing means nothing was
      // sent; any other stop may follow a submit, so the lock stays until
      // the operator has read the chain.
      const last = job.log?.at(-1) ?? "";
      if (job.state !== "done" && !stoppedBeforeSigning(job.log ?? [])) {
        markUnresolved(`"${job.action}" (job ${job.id})`, requestId);
        lockedJob = job.id;
        lockedFleet = job.fleet ?? lockedFleet;
        const finished = job;
        const fleet = lockedFleet;
        // A check reads the server's record again, of the press or else of
        // the job; the job as last read has ended and would show nothing new.
        lockedCheck =
          requestId === undefined
            ? () => void follow({ ...finished, state: "running" }, requestId)
            : () => void recover({ requestId, action: job.action ?? "owner action", fleet });
        show(`"${job.action}" (job ${job.id}) ${last.replace(/^failed: /, "") || "stopped"}.`, lockedCheck, true);
        return;
      }
      clear(requestId);
      const lines = (job.log ?? []).slice(-3).join("; ");
      ui.say(job.state === "done" ? `Done: ${job.action}. ${lines}` : `Not run: ${job.action}. ${lines}`);
    } finally {
      running = false;
    }
    await ui.refresh();
  }

  /**
   * After a POST whose answer was lost or unclear, find what the server did
   * with it by the page's own request id and follow the job it started. A
   * miss proves nothing: the signer keeps only its latest jobs and forgets
   * them on a restart, so the outcome stays unknown and owner actions stay
   * off until the operator has read the chain. It never sends the action again.
   */
  async function recover(press: Press): Promise<void> {
    const { requestId, action } = press;
    markUnresolved(`the "${action}" press`, requestId);
    lockedFleet = press.fleet;
    const retry = () => void recover(press);
    let job: OwnerJob | "no record";
    // Busy until the answer is read and handed to follow, which is busy in turn.
    inFlight++;
    try {
      const res = await deps.fetch(`/api/owner/requests/${requestId}`);
      if (res.status === 404) job = "no record";
      else if (!res.ok) throw new Error(`status ${res.status}`);
      else job = await res.json();
    } catch (err) {
      show(`No answer from the server (${(err as Error).message}); the action may have started. Do not press it again.`, retry, false);
      return;
    } finally {
      inFlight--;
    }
    if (job === "no record") {
      show(
        `The server keeps no record of the "${action}" press (it may have restarted), so whether it ran is unknown. Check the fleet, the queue and the vault on chain before pressing again.`,
        retry,
        true,
      );
      return;
    }
    return follow(job, requestId);
  }

  async function send(path: string, body: unknown, release: () => void, requestId: string, action: string, fleet: string): Promise<void> {
    let res: Response;
    let job: OwnerJob;
    try {
      res = await deps.fetch(`/api/owner${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-owner-request": requestId, "x-owner-fleet": fleet, "x-owner-after": deps.signerLatest() ?? "none" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      job = await res.json();
    } catch {
      // No answer, or not the signer's: it may or may not have started.
      return recover({ requestId, action, fleet });
    }
    if (res.status === 409 && job.unresolved) {
      // The signer holds an earlier action of unknown outcome, maybe another
      // tab's: this press is dropped and that action is followed, read-only,
      // so this page can acknowledge it once the chain is checked.
      forget(requestId);
      ui.say(`Not started: ${job.error}`);
      return follow({ id: job.unresolved, action: "an earlier owner action", state: "running" }, undefined);
    }
    if (res.status >= 400 && res.status < 500 && job.error) {
      forget(requestId);
      ui.say(`Not started: ${job.error}`);
      release();
      return;
    }
    if (!res.ok || !job.id) return recover({ requestId, action, fleet });
    // The press's fleet holds the lock's fleet from now, should the job be
    // lost before a read names it, as a reload's saved press does.
    lockedFleet = fleet;
    await follow(job, requestId);
  }

  /**
   * The signer reports a job it holds as of unknown outcome, perhaps another
   * tab's or an earlier load's: owner actions are off from now, as for a job
   * this page followed, with the same read-only check and, where the page
   * may give it, the acknowledgment. `fleet` is the fleet the job ran for,
   * as the signer names it.
   */
  function hold(job: string, fleet?: string): void {
    if (running || unresolved || !JOB_ID.test(job)) return;
    markUnresolved(`"an earlier owner action" (job ${job})`);
    lockedJob = job;
    lockedFleet = fleet;
    lockedCheck = () => void follow({ id: job, action: "an earlier owner action", state: "running" }, undefined);
    show(`The server's signer holds job ${job}, whose outcome is not known yet. Check the fleet, the queue and the vault on chain before acting again.`, lockedCheck, true);
  }

  return {
    /** What is unresolved, if anything: while it is, owner actions are off. */
    get unresolved(): string | null {
      return unresolved;
    },
    /** Whether an owner action is being sent or followed. */
    get running(): boolean {
      return running;
    },
    /** Whether owner actions may be sent now. */
    ready: (): boolean => deps.signerReady() && !unresolved,

    /**
     * Start one owner action on the server and follow it. Every owner POST
     * passes here, so the lock is read at the moment of sending, after any
     * check that came before it: an action that became unresolved, a signer
     * that changed or a job still running sends nothing. The request's id is
     * saved before it is sent; a browser that cannot save it sends nothing.
     * `fleet` is the fleet the pressed control was drawn for: the signer must
     * act on it now, here and again on the server before anything runs. The
     * press also names the latest job this page read from the signer, which
     * runs it only if no other press started since: of two tabs pressing on
     * the same reading, the signer runs one and refuses the other.
     * `release` gives the pressed control back when nothing was sent and
     * owner actions are still on.
     */
    async run(path: string, body: unknown, release: () => void, fleet: string | null): Promise<void> {
      if (unresolved || !deps.signerReady()) return void ui.say(deps.offReason());
      if (fleet === null || !deps.signerReady(fleet)) {
        return void ui.say("Not sent: this control was drawn for another fleet than the server's signer acts on now. Refresh the page and check the fleet before pressing again.");
      }
      if (running) {
        ui.say("Another owner action is still running; wait for it.");
        return release();
      }
      const others = outstanding();
      if (others === "unreadable") {
        ui.say("Not started: this browser cannot read its record of owner presses (site storage is off), so an earlier press could not be found again.");
        return release();
      }
      // A press another tab or an earlier load sent, outcome unknown: it is
      // looked up, read-only, and nothing new is sent.
      const [other] = others;
      if (other) return recover(other);
      const requestId = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const action = path.split("/")[1]!;
      if (!save(requestId, action, fleet)) {
        ui.say("Not started: this browser cannot keep a record of the press (site storage is off), so a reload could not find it again.");
        return release();
      }
      running = true;
      try {
        await send(path, body, release, requestId, action, fleet);
      } finally {
        running = false;
      }
    },

    /**
     * The operator checked the chain of the fleet this page shows, which must
     * be the fleet the press or job ran for when the page knows it. Owner
     * actions go back on only once the signer, which checks that fleet, answers
     * that it let this job go, or a good read of the signer shows it holds no
     * job, as for a press the signer kept no record of; a read showing it holds
     * another job moves the lock to that one. Otherwise the lock and its
     * recovery line stay. Answers whether owner actions are back on.
     */
    async acknowledge(): Promise<boolean> {
      const job = lockedJob;
      let next: { job: string; fleet?: string } | null = null;
      inFlight++;
      try {
        const fleet = ackFleet();
        if (fleet === null) throw new Error("this page does not show the fleet the signer acts on and the action ran for");
        let refusal = "";
        let released = false;
        if (job !== undefined) {
          const res = await deps.fetch(`/api/owner/acknowledge/${job}`, { method: "POST", headers: { "x-owner-fleet": fleet } });
          const answer: { acknowledged?: string; error?: string } = await res.json().catch(() => ({}));
          released = res.ok && answer.acknowledged === job;
          refusal = answer.error ?? `status ${res.status}`;
        }
        if (!released) {
          // Without the signer's receipt for this job (another tab may have
          // acknowledged it, or this press has no job the signer kept), only a
          // good read of what the signer holds now tells; a hold it reports,
          // perhaps read before this page knew its press's job, moves the lock.
          const read = await deps.fetch("/api/owner/info");
          const info: { fleet?: unknown; unresolved?: unknown; unresolvedFleet?: unknown } = read.ok ? await read.json() : {};
          // A signer now acting on another fleet than the acknowledgment names
          // says nothing about this fleet's job or press.
          if (read.ok && info.fleet !== fleet) {
            staleSince = reads;
            throw new Error("the signer now acts on another fleet than this page shows");
          }
          if (info.unresolved !== null && (typeof info.unresolved !== "string" || !JOB_ID.test(info.unresolved) || info.unresolved === job)) {
            throw new Error(refusal || (read.ok ? "the signer's hold could not be read" : `status ${read.status}`));
          }
          if (info.unresolved !== null) next = { job: info.unresolved, fleet: typeof info.unresolvedFleet === "string" ? info.unresolvedFleet : undefined };
        }
      } catch (err) {
        const what = job === undefined ? "the outcome is unknown" : `the signer did not confirm it let job ${job} go`;
        show(`Owner actions stay off: ${what} (${(err as Error).message}). Try again once it answers.`, line?.retry ?? lockedCheck, true);
        return false;
      } finally {
        inFlight--;
      }
      clear(lockedOn);
      if (next === null) return true;
      hold(next.job, next.fleet);
      return false;
    },

    /** Draw the recovery line again, as when a refresh drew another fleet's readings. */
    redraw,

    held: hold,

    /**
     * The page starts a reading of the signer, and passes the answer's
     * publication of signer and hold state to the function returned. An
     * answer that lands after a newer reading's answer is dropped, so
     * readings that overlap never put an older signer state back. A reading
     * started after an acknowledgment found the signer on another fleet ends
     * that staleness, and the recovery line is drawn again from it.
     */
    signerReading(): (publish: () => void) => void {
      const n = ++reads;
      return (publish) => {
        if (n < published) return;
        published = n;
        publish();
        if (staleSince !== null && n > staleSince) staleSince = null;
        redraw();
      };
    },

    /**
     * On load: a request an earlier load sent and never learned the outcome
     * of keeps owner actions off from now, and the returned lookup, run once
     * the page is drawn, resumes reading what became of it.
     */
    resume(): (() => Promise<void>) | null {
      const saved = outstanding();
      const [r] = saved === "unreadable" ? [] : saved;
      if (!r) return null;
      markUnresolved(`the "${r.action}" press`, r.requestId);
      lockedFleet = r.fleet;
      return () => recover(r);
    },
  };
}
