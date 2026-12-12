import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from "node:fs";
import { dirname } from "node:path";

import type { LogLine } from "./guardian.js";
import { OwnedLock } from "./lock.js";

// The verdict log: one JSON object per line, only ever appended to. It is the
// guardian's memory across restarts (which spends it already decided, which
// vaults it flagged, which spends still wait for the judge) and the feed the
// freeze executor and the LG1 panel read. One guardian writes a log at a time.

const bigints = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

export class VerdictLog {
  private readonly writer: OwnedLock;
  constructor(readonly path: string) {
    this.writer = new OwnedLock(`${path}.writer`);
  }

  /**
   * Makes this the log's only writer while this process runs; throws when a
   * guardian in another running process writes it. Two writers would each
   * decide the same spends.
   */
  claim(): void {
    if (!this.writer.tryTake(true)) throw new Error(`${this.path} is being written by another running guardian`);
  }

  release(): void {
    this.writer.release();
  }

  append(line: LogLine): void {
    mkdirSync(dirname(this.path), { recursive: true });
    // The "a" flag opens with O_APPEND: every write lands at the end, even
    // with another process appending, and nothing earlier is rewritten.
    appendFileSync(this.path, `${this.endsTorn() ? "\n" : ""}${JSON.stringify(line, bigints)}\n`, { flag: "a" });
  }

  /** True when the file's last byte is not a newline: a write was cut short. */
  private endsTorn(): boolean {
    if (!existsSync(this.path)) return false;
    const fd = openSync(this.path, "r");
    try {
      const size = fstatSync(fd).size;
      if (size === 0) return false;
      const last = Buffer.alloc(1);
      readSync(fd, last, 0, 1, size - 1);
      return last[0] !== 0x0a;
    } finally {
      closeSync(fd);
    }
  }

  /**
   * Every whole line so far. A last line cut short by a crash mid-write is
   * skipped, not fatal; the next append starts on a fresh line after it.
   */
  read(): LogLine[] {
    if (!existsSync(this.path)) return [];
    const lines: LogLine[] = [];
    for (const raw of readFileSync(this.path, "utf-8").split("\n")) {
      if (raw.trim() === "") continue;
      try {
        lines.push(JSON.parse(raw) as LogLine);
      } catch {
        // A torn line from an interrupted write.
      }
    }
    return lines;
  }
}
