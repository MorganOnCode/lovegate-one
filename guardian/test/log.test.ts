import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

// Intent: review of the guardian: a verdict line counts as published only
// when every byte of it reached the log, since the freeze executor reads
// whole lines and the guardian marks a line's spends decided once it is written.

/**
 * How many bytes each write takes (Infinity for a normal file), and the text
 * of a line whose next write takes all but its last byte, after which the
 * following write fails, as a disk that fills mid-line does.
 */
const limit = vi.hoisted(() => ({ bytes: Infinity, cut: undefined as string | undefined, failNext: false }));
vi.mock("node:fs", async (real) => {
  const fs = await real<typeof import("node:fs")>();
  const writeSync = ((fd: number, buf: Buffer, at: number = 0, length: number = buf.length - at): number => {
    if (limit.failNext) {
      limit.failNext = false;
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    }
    if (limit.cut !== undefined && buf.subarray(at, at + length).includes(limit.cut)) {
      limit.cut = undefined;
      limit.failNext = true;
      return fs.writeSync(fd, buf, at, length - 1);
    }
    return fs.writeSync(fd, buf, at, Math.min(length, limit.bytes));
  }) as unknown as typeof fs.writeSync;
  return { ...fs, writeSync };
});

const { VerdictLog } = await import("../src/log.js");
const { Guardian } = await import("../src/guardian.js");
const { fromRecording } = await import("../src/chain.js");
const { recorded } = await import("./recorded.js");
const line = { type: "baseline" as const, at: "2026-12-12T09:00:00.000Z", summary: "Took 3 spends older than 60 minutes as history, not judged.", spends: [] };

afterEach(() => void Object.assign(limit, { bytes: Infinity, cut: undefined, failNext: false }));

describe("the verdict log", () => {
  it("writes the whole line when the file takes a few bytes at a time", async () => {
    const log = new VerdictLog(join(mkdtempSync(join(tmpdir(), "guardian-log-")), "fleet.jsonl"));
    await log.claim();
    limit.bytes = 7;
    log.append(line);
    log.append({ ...line, summary: "second" });
    expect(log.read()).toEqual([line, { ...line, summary: "second" }]);
    log.release();
  });

  it("publishes no line whose newline did not land, even when all its JSON did", async () => {
    const log = new VerdictLog(join(mkdtempSync(join(tmpdir(), "guardian-log-")), "fleet.jsonl"));
    await log.claim();
    limit.cut = line.summary;
    expect(() => log.append(line)).toThrow(/no space left/);
    expect(log.read()).toEqual([]);
    log.append({ ...line, summary: "second" });
    expect(log.read()).toEqual([{ ...line, summary: "second" }]);
    log.release();
  });

  it("decides a spend once when its verdict's newline did not land: by a retry, and not again after a restart", async () => {
    const log = new VerdictLog(join(mkdtempSync(join(tmpdir(), "guardian-log-")), "fleet.jsonl"));
    await log.claim();
    const reading = fromRecording(recorded());
    const g = new Guardian({ log, network: "preprod", fleet: "f", now: () => reading.at });
    g.start(reading.vaults.map((v) => v.terms.name));
    // The coverage and baseline lines land; the verdict after them stops one byte short.
    limit.cut = '"type":"verdict"';
    expect(() => g.pass(reading)).toThrow(/no space left/);
    const retried = g.pass(reading);
    expect(retried?.type).toBe("verdict");
    const restarted = new Guardian({ log, network: "preprod", fleet: "f", now: () => reading.at });
    expect(restarted.pass(reading)).toBeUndefined();
    const verdicts = log.read().filter((l) => l.type === "verdict");
    expect(verdicts).toEqual([retried]);
    log.release();
  });

  it("throws instead of returning when the file takes nothing more", () => {
    const log = new VerdictLog(join(mkdtempSync(join(tmpdir(), "guardian-log-")), "fleet.jsonl"));
    limit.bytes = 0;
    expect(() => log.append(line)).toThrow(/took no more of a verdict line/);
  });
});
