import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, writeSync } from "node:fs";
import { dirname } from "node:path";

import type { LogLine } from "./guardian.js";
import { lockFile } from "./lock.js";
import { Plain } from "./redact.js";

// The verdict log: one JSON object per line, only ever appended to. It is the
// guardian's memory across restarts (which spends it already decided, which
// vaults it flagged, which spends still wait for the judge) and the feed the
// freeze executor and the LG1 panel read. One guardian writes a log at a time.

const bigints = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

export class VerdictLog {
  /** The locked descriptor while this is the log's writer; every read and write then goes through it. */
  private fd?: number;
  constructor(readonly path: string) {}

  /**
   * Makes this the log's only writer while it is held; throws when another
   * guardian holds it. Two writers would each decide the same spends. From
   * here on the log is read and written only through the locked open file,
   * so a path replaced meanwhile cannot send writes to a file nobody locked.
   */
  async claim(onWait?: () => void): Promise<void> {
    if (this.fd !== undefined) return;
    mkdirSync(dirname(this.path), { recursive: true });
    this.fd = await lockFile(this.path, onWait);
  }

  release(): void {
    if (this.fd !== undefined) closeSync(this.fd);
    this.fd = undefined;
  }

  append(line: LogLine): void {
    const text = `${JSON.stringify(line, bigints)}\n`;
    this.withFile("a+", (fd) => {
      // The descriptor is open with O_APPEND: every write lands at the end and nothing earlier is rewritten.
      // One write may take fewer bytes than asked; the line is published only once every byte is,
      // its newline last, and an error stops the caller before it counts the line's spends as decided.
      // A cut line left by an earlier failed append is closed with a NUL first: JSON allows no raw NUL,
      // in a string or out, so the cut line can never parse, even if all of it but its newline landed.
      const bytes = Buffer.from(`${endsTorn(fd) ? "\u0000\n" : ""}${text}`, "utf-8");
      for (let at = 0; at < bytes.length; ) {
        const n = writeSync(fd, bytes, at, bytes.length - at);
        if (n <= 0) throw new Plain(`${this.path} took no more of a verdict line`);
        at += n;
      }
    });
  }

  /**
   * Every published line so far: one that ends in its newline and parses. A
   * last line cut short by a crash or a failed write is not published, even
   * when its JSON is whole, so the spends it names are decided again.
   */
  read(): LogLine[] {
    if (this.fd === undefined && !existsSync(this.path)) return [];
    const text = this.withFile("r", (fd) => {
      const size = fstatSync(fd).size;
      const buf = Buffer.alloc(size);
      let at = 0;
      while (at < size) {
        const n = readSync(fd, buf, at, size - at, at);
        if (n === 0) break;
        at += n;
      }
      return buf.subarray(0, at).toString("utf-8");
    });
    const lines: LogLine[] = [];
    // The piece after the last newline is unpublished: empty, or a cut line.
    for (const raw of text.split("\n").slice(0, -1)) {
      if (raw.trim() === "") continue;
      try {
        lines.push(JSON.parse(raw) as LogLine);
      } catch {
        // A cut line closed by a later append.
      }
    }
    return lines;
  }

  /** Runs `use` on the locked descriptor, or, for a log this process does not write, on one opened for it. */
  private withFile<T>(flags: string, use: (fd: number) => T): T {
    if (this.fd !== undefined) return use(this.fd);
    mkdirSync(dirname(this.path), { recursive: true });
    const fd = openSync(this.path, flags);
    try {
      return use(fd);
    } finally {
      closeSync(fd);
    }
  }
}

/** True when the file's last byte is not a newline: a write was cut short. */
function endsTorn(fd: number): boolean {
  const size = fstatSync(fd).size;
  if (size === 0) return false;
  const last = Buffer.alloc(1);
  readSync(fd, last, 0, 1, size - 1);
  return last[0] !== 0x0a;
}
