import { closeSync, existsSync, fstatSync, mkdirSync, openSync, unlinkSync } from "node:fs";
import { createConnection, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Plain } from "./redact.js";

// One writer per verdict log, tied to the log file itself, not to how its
// path is spelled: the lock is named by the file's device and inode, in one
// folder per account user, so every alias of one log meets the same lock,
// two logs never share one, and a process's TMPDIR changes nothing.
//
// The lock is a listening Unix socket. Binding a socket path is atomic, and
// the system stops the socket listening the moment its process ends, however
// it ends; only the socket file stays behind. A file nobody answers on is
// therefore a dead holder's, but removing it could race a second taker, so
// it is never removed: the lock is the first of numbered socket paths
// (.0, .1, ...) that no dead holder left, and a taker steps past each dead
// one. Two takers reaching the same free number cannot both bind it; the one
// that loses finds the winner answering. The same holds on Linux and macOS.

/** Socket files dead holders may leave before the lock gives up, so a fault cannot loop forever. */
const MAX_GENERATIONS = 10_000;

/** One folder per account user, outside any TMPDIR a process was given; short, as socket paths are limited. */
function lockFolder(): string {
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  return uid === undefined ? join(tmpdir(), "lg1-guardian-locks") : `/tmp/lg1-guardian-${uid}`;
}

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
    const folder = lockFolder();
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const at = (n: number) => join(folder, `log-${dev}-${ino}.${n}.sock`);
    for (let n = 0; n < MAX_GENERATIONS; n++) {
      const server = createServer((socket) => socket.end());
      const failed = await new Promise<NodeJS.ErrnoException | undefined>((done) => {
        server.once("error", (e) => done(e as NodeJS.ErrnoException));
        server.listen(at(n), () => done(undefined));
      });
      if (failed) {
        if (failed.code !== "EADDRINUSE") throw failed;
        if (await answers(at(n))) throw this.held();
        continue; // a dead holder's socket file
      }
      // The lock must not keep a finished guardian running.
      server.unref();
      this.server = server;
      this.socketFile = at(n);
      // A later number answering means a live holder is past a socket file
      // someone removed by hand: that holder keeps the lock.
      for (let m = n + 1; existsSync(at(m)); m++) {
        if (await answers(at(m))) {
          this.release();
          throw this.held();
        }
      }
      process.once("exit", () => this.release());
      return;
    }
    throw new Plain(`${this.path}: ${MAX_GENERATIONS} guardians that wrote it ended without releasing it`);
  }

  release(): void {
    this.server?.close();
    this.server = undefined;
    if (this.socketFile) {
      // Only the holder removes its own socket file, and only while it still holds it.
      try {
        unlinkSync(this.socketFile);
      } catch {
        // Already gone: closing the server removes it on some systems.
      }
      this.socketFile = undefined;
    }
  }

  private held(): Plain {
    return new Plain(`${this.path} is being written by another running guardian`);
  }
}

function answers(address: string): Promise<boolean> {
  return new Promise((done) => {
    const c = createConnection(address);
    c.once("connect", () => (c.destroy(), done(true)));
    c.once("error", () => done(false));
  });
}
