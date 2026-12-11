// What the live demo's owner signer tells the page about a command it ran
// (see owner-signer.ts). Browser-safe: the console reads a failed job's
// receipt with stoppedBeforeSigning.

import { FLEET_CHANGED_EXIT, PRE_SIGN_EXIT } from "../agent.js";

const BEFORE_SIGNING = "refused before signing";

/**
 * What the page may see of one CLI output line: a confirmed step with its
 * transaction hash, or the wait before a Settings change applies. Any other
 * line is dropped, so text the CLI did not mean as a receipt never leaves
 * this process.
 */
export function receiptOf(line: string): string | null {
  const step = /^\s*(fleet (?:un)?frozen \((?:propose|apply)\)|owner co-signed refill|vault [A-Za-z0-9_-]+ limits changed)(?: [0-9a-f]{64})?: ([0-9a-f]{64})$/.exec(line);
  if (step) return `${step[1]}: ${step[2]}`;
  const wait = /waiting until (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) to apply/.exec(line);
  if (wait) return `waiting until ${wait[1]} to apply`;
  return null;
}

/** A receipt line of a step that went on chain: its signature was used. */
const CONFIRMED = /^(fleet (un)?frozen \((propose|apply)\)|owner co-signed refill|vault [A-Za-z0-9_-]+ limits changed): [0-9a-f]{64}$/;

/**
 * A failed command's cause in a few fixed words, from its output `lines` and
 * its exit `code`. A refusal before signing is named only from the CLI's exit
 * codes for one: `cosign`'s (PRE_SIGN_EXIT), and any command's fleet check
 * (FLEET_CHANGED_EXIT), and only when no step confirmed; anything else may have stopped after a submit, so the operator is
 * sent to read the chain, not to try again. A missing queue file is not one
 * of them: `cosign` removes the file after its transaction confirms, so its
 * absence says nothing about when it went.
 */
export function failureOf(action: string, lines: string[], code: number | undefined): string {
  const text = lines.join("\n");
  const unknown = /^outcome unknown: ([0-9a-f]{64})$/m.exec(text);
  if (unknown) return `it submitted transaction ${unknown[1]}, but the provider was over its limit and the chain does not show it yet: outcome unknown, so check that hash before acting again`;
  const signedNothing = action === "cosign" && !lines.some((l) => CONFIRMED.test(receiptOf(l) ?? ""));
  if (signedNothing && code === PRE_SIGN_EXIT.mismatch) return `${BEFORE_SIGNING}: the request does not match its transaction or has expired`;
  if (signedNothing && code === PRE_SIGN_EXIT.notARequest) return `${BEFORE_SIGNING}: that is not a co-sign request id`;
  // The fleet is checked as each command starts, before it signs anything.
  if (code === FLEET_CHANGED_EXIT && !lines.some((l) => CONFIRMED.test(receiptOf(l) ?? ""))) {
    return `${BEFORE_SIGNING}: the deployment record now names another fleet than the page showed; refresh the page`;
  }
  return "it stopped, and a transaction may already be submitted: refresh and check the fleet, the queue and the vault on chain before acting again";
}

/**
 * Whether a failed job's receipt says it stopped before anything was
 * signed, so nothing was sent: its last line is such a refusal and no line
 * before it is a confirmed step. Any other failure may follow a submit.
 */
export function stoppedBeforeSigning(log: string[]): boolean {
  return (log.at(-1) ?? "").startsWith(`failed: ${BEFORE_SIGNING}:`) && !log.slice(0, -1).some((l) => CONFIRMED.test(l));
}
