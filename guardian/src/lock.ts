import { closeSync, openSync, fstatSync, unlinkSync } from "node:fs";
import { createConnection, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Plain } from "./redact.js";

// One writer per verdict log, tied to the log file itself, not to how its
// path is spelled: the lock's name is the file's device and inode, so every
// alias of one log meets the same lock and two logs never share one.
//
// On Linux the lock is a listening socket in the abstract namespace. Only one
// process can listen on a name, the kernel frees it the moment that process
// ends however it ends, and it lives in no file system and no port range, so
// nothing else competes for it. Elsewhere it is a socket file in the system's
// temporary folder: a live holder answers on it; a socket file nobody answers
// on was left by a guardian that ended without releasing it, and the lock
// refuses and names the file rather than remove it, because two guardians
// removing it at once could each take the lock.

const ABSTRACT = process.platform === "linux";

export class FileLock {
  private server?: Server;
  private socketFile?: string;
  constructor(readonly path: string) {}

  /** Takes the lock, creating the file if needed; throws, saying who holds it, when it cannot. */
  async take(): Promise<void> {
    if (this.server) return;
    const fd = openSync(this.path, "a");
    const { dev, ino } = fstatSync(fd);
    closeSync(fd);
    const name = `lg1-guardian-log-${dev}-${ino}`;
    const address = ABSTRACT ? `\0${name}` : join(tmpdir(), `${name}.sock`);
    const server = createServer((socket) => socket.end());
    const failed = await new Promise<NodeJS.ErrnoException | undefined>((done) => {
      server.once("error", (e) => done(e as NodeJS.ErrnoException));
      server.listen(address, () => done(undefined));
    });
    if (!failed) {
      // The lock must not keep a finished guardian running.
      server.unref();
      this.server = server;
      if (!ABSTRACT) {
        this.socketFile = address;
        process.once("exit", () => this.release());
      }
      return;
    }
    if (failed.code !== "EADDRINUSE") throw failed;
    if (ABSTRACT || (await answers(address))) throw new Plain(`${this.path} is being written by another running guardian`);
    throw new Plain(`${this.path} was being written by a guardian that ended without releasing it; once no guardian runs, remove ${address}`);
  }

  release(): void {
    this.server?.close();
    this.server = undefined;
    if (this.socketFile) {
      try {
        unlinkSync(this.socketFile);
      } catch {
        // Already gone: closing the server removes it on most systems.
      }
      this.socketFile = undefined;
    }
  }
}

function answers(address: string): Promise<boolean> {
  return new Promise((done) => {
    const c = createConnection(address);
    c.once("connect", () => (c.destroy(), done(true)));
    c.once("error", () => done(false));
  });
}
