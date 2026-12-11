import { type NetworkInput, output, type Signer, TxBuilder } from "@meshsdk/core";

import type { ChainProvider } from "../node.js";
import { signCallKeepingReserve } from "./live-round.js";

/**
 * The live agent's payment for one call: built from one read of the float's
 * outputs, checked to keep the reserve, then signed by the agent's wallet. A
 * build from that read is a data-only snapshot with nothing to sign with, so
 * the wallet is named as the signer; without it Mesh refuses to sign.
 */
export async function checkedCallPayment(
  chain: { network: NetworkInput; provider: ChainProvider },
  wallet: Signer & Parameters<TxBuilder["readPayer"]>[0],
  seller: string,
  price: bigint,
) {
  const builder = new TxBuilder({ network: chain.network, provider: chain.provider });
  const payer = await builder.readPayer(wallet);
  return signCallKeepingReserve(
    payer,
    price,
    () => builder.build([output({ address: seller, value: [{ unit: "lovelace", quantity: price.toString() }] })], { payer }),
    (built) => built.sign({ signers: wallet }),
  );
}
