import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";

// A lock file that names its owner (process id and a random token). It is
// taken over only when its owner's process is gone, and released only by its
// owner, so neither a slow holder nor a successor ever loses it.

/** True while a process with this id exists on this computer. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists under another user.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

type Owner = { pid: number; token: string };

function ownerOf(path: string): Owner | undefined {
  try {
    const o = JSON.parse(readFileSync(path, "utf-8")) as Owner;
    return Number.isInteger(o.pid) && typeof o.token === "string" ? o : undefined;
  } catch {
    return undefined;
  }
}

export class OwnedLock {
  private readonly token = randomBytes(12).toString("hex");
  constructor(readonly path: string) {}

  /**
   * Takes the lock if it is free or its owner's process is gone; true when
   * this object holds it. `reentrant` lets a holder in the same process (a
   * restarted guardian in a test or replay) take it over.
   */
  tryTake(reentrant = false): boolean {
    mkdirSync(dirname(this.path), { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.path, "wx", 0o600);
        writeSync(fd, JSON.stringify({ pid: process.pid, token: this.token }));
        closeSync(fd);
        return true;
      } catch {
        const o = ownerOf(this.path);
        // An unreadable lock may be one being written this instant: not taken.
        if (!o) return false;
        if (o.token === this.token) return true;
        if (alive(o.pid) && !(reentrant && o.pid === process.pid)) return false;
        // Move the dead owner's lock aside, then remove it only if it is still
        // the one judged dead; a successor's lock is put back.
        const aside = `${this.path}.${process.pid}.${this.token}.stale`;
        try {
          renameSync(this.path, aside);
        } catch {
          continue;
        }
        const moved = ownerOf(aside);
        if (moved && moved.token === o.token) rmSync(aside, { force: true });
        else if (!existsSync(this.path)) renameSync(aside, this.path);
        else rmSync(aside, { force: true });
      }
    }
    return false;
  }

  release(): void {
    if (ownerOf(this.path)?.token === this.token) rmSync(this.path, { force: true });
  }
}
