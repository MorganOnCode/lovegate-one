/**
 * The checks the client makes itself, before anything is built or sent. Each
 * has a stable name so a program (the MCP server) can tell an agent which one
 * refused without reading the message, which is for people and may change.
 */
export type ClientRefusalRule =
  /** The payee's address is for another network. */
  | "network"
  /** The float lacks an asset a refill of the budget asset cannot add. */
  | "float-asset"
  /** The refill, with its fee, is more than the budget left this period. */
  | "budget-per-period"
  /** The vault holds less than the refill, above its own minimum ADA. */
  | "vault-balance"
  /** The vault is closed or was never created. */
  | "vault-closed";

/** An error the client raises when one of its own checks refuses a spend. */
export class ClientRefusal extends Error {
  constructor(
    readonly rule: ClientRefusalRule,
    message: string,
  ) {
    super(message);
    this.name = "ClientRefusal";
  }
}
