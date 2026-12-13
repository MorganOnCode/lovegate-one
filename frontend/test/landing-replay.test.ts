import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Replay } from "../src/landing/replay";

// The landing page's replay: a waiting
// request lasts until it is approved, declined or expires; ordinary controls
// keep the figures shown; and the recorded transactions move them by their
// own amounts on preprod (payment 6e51ce6f: 1 ADA and a 0.169725 network fee
// from the wallet; co-signed refill 72f95fe3: 10.13784 from the vault, 8.260075
// to the wallet).

let replay: Replay;
beforeEach(() => {
  vi.useFakeTimers();
  replay = new Replay(() => {});
});
afterEach(() => {
  replay.stop();
  vi.useRealTimers();
});

const run = (ms: number) => vi.advanceTimersByTime(ms);

describe("landing replay", () => {
  it("keeps a waiting request and its countdown through funding and a cancelled freeze", () => {
    replay.ask(false);
    run(5_000);
    replay.fund();
    replay.askFreeze(false);
    replay.cancelFreeze();
    run(5_000);
    expect(replay.state.waiting).toBe(true);
    expect(replay.state.secs).toBe(590);
    expect(replay.state.vault).toBe(267.59);
  });

  it("moves the figures by the recorded refill and payment, and keeps them for the next control", () => {
    replay.ask(false);
    replay.approve();
    run(5_000);
    replay.playPay(false);
    run(5_000);
    expect(replay.state.vault).toBeCloseTo(257.45216, 5);
    expect(replay.state.used).toBeCloseTo(10.13784, 5);
    expect(replay.state.wallet).toBeCloseTo(13.31035, 5);
    replay.askFreeze(false);
    replay.doFreeze();
    run(5_000);
    replay.unfreeze();
    expect(replay.state.wallet).toBeCloseTo(13.31035, 5);
  });

  it("refuses a third refill in the hour and moves nothing", () => {
    for (let i = 0; i < 2; i++) {
      replay.ask(false);
      replay.approve();
      run(5_000);
    }
    const before = { vault: replay.state.vault, wallet: replay.state.wallet, used: replay.state.used };
    replay.ask(false);
    replay.approve();
    run(5_000);
    expect(replay.state.refused).toBe(true);
    expect({ vault: replay.state.vault, wallet: replay.state.wallet, used: replay.state.used }).toEqual(before);
    expect(replay.state.hashes).toEqual([]);
  });

  it("expires a request by its deadline, even when the tab slept through the countdown", () => {
    replay.ask(false);
    vi.setSystemTime(Date.now() + 601_000);
    replay.approve();
    run(5_000);
    expect(replay.state.waiting).toBe(false);
    expect(replay.state.vault).toBe(267.59);
    expect(replay.state.hashes).toEqual([]);
  });

  it("finishes a running step before unfreezing or freezing", () => {
    replay.askFreeze(false);
    replay.doFreeze();
    run(5_000);
    replay.fund();
    run(600);
    replay.unfreeze();
    run(5_000);
    expect(replay.state.frozen).toBe(true);
    expect(replay.state.busy).toBe(false);
    expect(replay.state.vault).toBeCloseTo(317.59, 5);
  });

  it("shows a payment the fee reserve stops as waiting for a refill, with no earlier receipt", () => {
    replay.playPay(false);
    run(5_000);
    replay.playPay(false);
    expect(replay.state.hashes).toEqual([]);
    expect(replay.state.stage).toBe(-1);
    expect(replay.state.status).toBe("low");
    expect(replay.state.wallet).toBeCloseTo(5.050275, 5);
  });
});
