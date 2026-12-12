import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

// `just verify-deployment` checks the record against the blueprint it just
// rebuilt: a blueprint whose agent_rule compiles to other code must fail the
// rule of every vault, while the library's scripts keep matching. The other
// code is the blueprint's own drip_forwarder, a real compiled validator.

vi.mock("./blueprint.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./blueprint.js")>();
  const bp = real.bundledBlueprint;
  if (bp === null) return real;
  const other = bp.validators.find((v) => v.title.endsWith(".drip_forwarder.withdraw"))!.compiledCode;
  const changed = {
    ...bp,
    validators: bp.validators.map((v) => (v.title.endsWith(".agent_rule.withdraw") ? { ...v, compiledCode: other } : v)),
  };
  return { ...real, bundledBlueprint: changed };
});

const { hasBundledBlueprint } = await import("./blueprint.js");
const { parseDeployment } = await import("./deployment.js");
const { verifyDeployment } = await import("./verify.js");

// Before the on-chain build there is no blueprint to change: skipped.
describe.runIf(hasBundledBlueprint())("verifyDeployment against a changed agent_rule", () => {
  it("fails every agent_rule, earlier ones included, and the rule's published reference, nothing else", () => {
    const d = parseDeployment(readFileSync(new URL("../../deployments/preprod.json", import.meta.url), "utf8"));
    const failed = verifyDeployment(d).checks.filter((c) => !c.ok).map((c) => `${c.subject}: ${c.field}`);
    expect(failed).toEqual([
      "vault agent-1: agent_rule script",
      "vault agent-1: earlier agent_rule script",
      "vault agent-2: agent_rule script",
      "vault agent-2: reference script (none of this vault's scripts)",
    ]);
  });
});
