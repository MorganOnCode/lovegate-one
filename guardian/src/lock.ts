import { createHash } from "node:crypto";
import { createConnection, createServer, type Server } from "node:net";

// A lock the operating system holds for its owner: a listening socket on the
// loopback interface, on a port drawn from the lock's name. Only one process
// can listen on it, and the kernel frees it the moment that process ends, so
// a crash never leaves a stale lock and no one can take a live one. A port an
// unrelated program happens to use is told apart by a greeting, and the lock
// then refuses rather than guess.

const greeting = (name: string) => `lg1-guardian-lock ${name}\n`;

/** A port in the dynamic range, the same for the same name on every run. */
function portFor(name: string): number {
  return 49_152 + (createHash("sha256").update(name).digest().readUInt32BE(0) % 16_384);
}

export class PortLock {
  private server?: Server;
  constructor(readonly name: string) {}

  get held(): boolean {
    return this.server !== undefined;
  }

  /** Takes the lock; throws, saying who holds it, when it cannot. */
  async take(): Promise<void> {
    if (this.server) return;
    const server = createServer((socket) => socket.end(greeting(this.name)));
    const port = portFor(this.name);
    const taken = await new Promise<NodeJS.ErrnoException | undefined>((done) => {
      server.once("error", (e) => done(e as NodeJS.ErrnoException));
      server.listen({ port, host: "127.0.0.1", exclusive: true }, () => done(undefined));
    });
    if (!taken) {
      // The lock must not keep a finished guardian running.
      server.unref();
      this.server = server;
      return;
    }
    if (taken.code !== "EADDRINUSE") throw taken;
    const answer = await new Promise<string>((done) => {
      let text = "";
      const c = createConnection({ port, host: "127.0.0.1" });
      c.setTimeout(2_000, () => c.destroy());
      c.on("data", (d) => (text += d));
      c.on("close", () => done(text));
      c.on("error", () => done(text));
    });
    if (answer === greeting(this.name)) throw new Error(`${this.name} is held by another running guardian`);
    throw new Error(`the lock port ${port} for ${this.name} is used by another program`);
  }

  release(): void {
    this.server?.close();
    this.server = undefined;
  }
}
