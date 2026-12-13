import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";

import { Plain } from "./redact.js";

// One writer per verdict log: an exclusive flock(2) on the log file, held by
// the writing process's own descriptor for as long as it writes.
//
// flock belongs to the open file, not to a path or a process: every alias of
// one log meets the same lock, a log path replaced later does not move it,
// and it lasts while any descriptor on that open file stays open. Node has no
// flock call, so the guardian opens the log, hands that open file to a small
// perl process (perl ships with Linux and macOS) as its descriptor 3, and
// perl takes the lock on it and exits. The lock then stays with the
// guardian's descriptor, which it keeps and uses for every read and write of
// the log, and the kernel drops it when the guardian closes it or ends,
// however it ends. No path or name from the caller reaches perl.

/** How long a taker waits for a lock that a guardian is releasing. */
const WAIT_MS = 2_000;

const TAKE = `
use strict; use Fcntl qw(:flock);
$| = 1;
open(my $f, '<&=', 3) or do { print "error\\n"; exit 2 };
my $until = time() + $ARGV[0] / 1000;
my $said = 0;
until (flock($f, LOCK_EX | LOCK_NB)) {
  if (time() >= $until) { print "busy\\n"; exit 1 }
  print "waiting\\n" unless $said++;
  select(undef, undef, undef, 0.05);
}
print "held\\n";
`;

/**
 * Opens `path` for appending and reading, creating it if needed, and locks
 * it for this process; returns the locked descriptor, or throws, saying who
 * holds it. Closing the descriptor releases the lock. `onWait` hears, once,
 * that another guardian holds the lock and this one is waiting for it.
 */
export async function lockFile(path: string, onWait?: () => void): Promise<number> {
  // "a+": O_APPEND, so every write lands at the end, and readable for the log's own reads.
  const fd = openSync(path, "a+");
  const answer = await new Promise<string>((done) => {
    const taker = spawn("perl", ["-e", TAKE, "--", String(WAIT_MS)], { stdio: ["ignore", "pipe", "ignore", fd] });
    let text = "";
    let heardWait = false;
    taker.stdout!.on("data", (d: Buffer) => {
      text += d.toString();
      if (!heardWait && text.startsWith("waiting\n")) {
        heardWait = true;
        onWait?.();
      }
    });
    taker.once("error", (e) => done(`error ${(e as NodeJS.ErrnoException).code ?? ""}`));
    taker.once("close", () => done(text.trim()));
  });
  const last = answer.split("\n").pop() ?? "";
  if (last === "held") return fd;
  closeSync(fd);
  if (last === "busy") throw new Plain(`${path} is being written by another running guardian`);
  throw new Plain(`${path} could not be locked for writing (perl answered ${JSON.stringify(answer || "nothing")})`);
}
