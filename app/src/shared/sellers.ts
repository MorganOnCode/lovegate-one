/**
 * The sellers typed into the Budget page: addresses separated by spaces,
 * commas or new lines, each kept once in the order given. The vault's
 * allow-list holds exactly these, and the agent's client pays no one else, so
 * an address for another network is refused here rather than saved.
 */
export function parseSellers(text: string): { sellers: string[]; problem?: string } {
  const sellers = [...new Set(text.split(/[\s,]+/).filter(Boolean))];
  const bad = sellers.find((s) => !/^addr_test1[02-9ac-hj-np-z]+$/.test(s));
  if (bad) return { sellers, problem: `${bad} is not a test network address` };
  if (sellers.length === 0) return { sellers, problem: "Add at least one seller the agent may pay" };
  return { sellers };
}
