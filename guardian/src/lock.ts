import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync } from "node:fs";

import { Plain } from "./redact.js";

// One writer per verdict log: an exclusive flock(2) on the log file itself,
// held for the writer's whole life. The kernel keeps it on the file, not on
// a path, so every alias of one log meets the same lock; it is taken
// atomically, and the kernel drops it the moment its holder ends, however it
// ends, so there is no stale state for anyone to clean up.
//
// Node has no flock of its own, so a small perl process (perl ships with
// Linux and macOS) takes the lock and holds it while its standard input
// stays open. The guardian keeps that pipe; when the guardian ends, the pipe
// closes and the holder exits, releasing the lock. If the holder ends while
// the guardian still writes, the guardian stops: it no longer owns the log.

/** How long a taker waits for a lock a just-ended guardian's holder is still releasing. */
const WAIT_MS = 2_000;

const HOLDER = `
use strict; use Fcntl qw(:flock);
$| = 1;
open(my $f, '>>', $ARGV[0]) or do { print "error\\n"; exit 2 };
my $until = time() + $ARGV[1] / 1000;
until (flock($f, LOCK_EX | LOCK_NB)) {
  if (time() >= $until) { print "busy\\n"; exit 1 }
  select(undef, undef, undef, 0.05);
}
print "held\\n";
1 while sysread(STDIN, my $b, 4096);
`;

export class FileLock {
  private holder?: ChildProcess;
  constructor(readonly path: string) {}

  /** Takes the lock, creating the file if needed; throws, saying who holds it, when it cannot. */
  async take(): Promise<void> {
    if (this.holder) return;
    closeSync(openSync(this.path, "a"));
    const holder = spawn("perl", ["-e", HOLDER, this.path, String(WAIT_MS)], { stdio: ["pipe", "pipe", "ignore"] });
    const answer = await new Promise<string>((done) => {
      let text = "";
      holder.stdout!.on("data", (d: Buffer) => {
        text += d.toString();
        if (text.includes("\n")) done(text.trim());
      });
      holder.once("error", (e) => done(`error ${(e as NodeJS.ErrnoException).code ?? ""}`));
      holder.once("exit", () => done(text.trim()));
    });
    if (answer !== "held") {
      holder.kill();
      if (answer === "busy") throw new Plain(`${this.path} is being written by another running guardian`);
      throw new Plain(`${this.path} could not be locked for writing (perl answered ${JSON.stringify(answer || "nothing")})`);
    }
    this.holder = holder;
    holder.once("exit", () => {
      if (this.holder !== holder) return;
      // Without the lock another guardian may now write this log: stop rather than write beside it.
      console.error(`${this.path}: the lock holder ended, so this guardian stops writing`);
      process.exit(1);
    });
    // The holder and its pipes must not keep a finished guardian running.
    holder.unref();
    for (const s of [holder.stdin, holder.stdout]) (s as unknown as { unref?: () => void } | null)?.unref?.();
  }

  release(): void {
    const holder = this.holder;
    this.holder = undefined;
    holder?.stdin?.end();
    holder?.kill();
  }
}
