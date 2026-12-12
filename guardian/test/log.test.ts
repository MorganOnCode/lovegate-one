import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

// Intent: review of the guardian: a verdict line counts as published only
// when every byte of it reached the log, since the freeze executor reads
// whole lines and the guardian marks a line's spends decided once it is written.

/** How many bytes each write takes; Infinity for a normal file. */
const limit = vi.hoisted(() => ({ bytes: Infinity }));
vi.mock("node:fs", async (real) => {
  const fs = await real<typeof import("node:fs")>();
  const writeSync = ((fd: number, buf: Buffer, at = 0, length = buf.length - at) =>
    fs.writeSync(fd, buf, at, Math.min(length, limit.bytes))) as typeof fs.writeSync;
  return { ...fs, writeSync };
});

const { VerdictLog } = await import("../src/log.js");
const line = { type: "baseline" as const, at: "2026-12-12T09:00:00.000Z", summary: "Took 3 spends older than 60 minutes as history, not judged.", spends: [] };

afterEach(() => void (limit.bytes = Infinity));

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

  it("throws instead of returning when the file takes nothing more", () => {
    const log = new VerdictLog(join(mkdtempSync(join(tmpdir(), "guardian-log-")), "fleet.jsonl"));
    limit.bytes = 0;
    expect(() => log.append(line)).toThrow(/took no more of a verdict line/);
  });
});
