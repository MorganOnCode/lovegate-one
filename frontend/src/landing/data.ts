// Everything the landing page states about the project and its preprod runs.
// Amounts are preprod test ADA. The replay's figures (READ_AT) were read from
// the hosted demo and the deployment record on 11 Dec 2026 at about 11:20 UTC;
// the receipts section's figures come from a later recount (RECEIPTS_READ_AT).
// The page reads nothing live, so a later figure changes only this file.

export const READ_AT = "11 Dec 2026, 11:20 UTC";

const TX = "https://preprod.cardanoscan.io/transaction/";

export interface Hash {
  short: string;
  full: string;
  href: string;
}

export function hash(full: string): Hash {
  return { short: `${full.slice(0, 8)}…`, full, href: TX + full };
}

export const REPO = "https://github.com/MorganOnCode/lovegate-one";
/** LG1's website; this replay is published beside it as its backup (vite.pages.config.ts). */
export const SITE = "https://lovegate.one/";

export const TXS = {
  agent3Created: hash("0c0c926477e709a7c448f7ce72af954b0312062066ad9c3ea39309f448e8f5de"),
  payment: hash("6e51ce6f73970180d972af845905fb43ad85c9ca38822f23ca70293fd5100ccc"),
  cosigned: hash("72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab"),
  freezePropose: hash("2932695d4386678c58ff3c335f42b9b73dfeaf5b0cae6affaef530e6387a63f2"),
  freezeApply: hash("e4a6deb273c07d10c9711756a30fa1a2e0b371f1d369498cbe9a5f82b0af8ec2"),
  agent2Closed: hash("4a31fb905f131a5f30afc3eb0c226a28f85bcb0b5837db3748294ecaaa198c6f"),
};

/** agent-3, the hosted demo's live agent, as read when the replay starts. */
export const AGENT3 = {
  vault: 267.59,
  wallet: 6.22,
  budget: 30,
  period: "an hour",
  cosignAbove: 8,
  expires: "18 Dec 2026",
  // The recorded runs: the live agent then ran a round every 120 s (its status reads roundSeconds 120).
  roundEvery: "2 minutes",
  lastAction: "paid the seller 1 ADA · 11:13 UTC",
};

// What the two replayed transactions moved, read from the chain: the replay
// applies these to the figures above, so its balances change by the recorded
// amounts. The payment (TXS.payment) took 1 ADA for the seller and its
// network fee from agent-3's wallet. The co-signed refill (TXS.cosigned) took
// 9 ADA and the 1.14 protocol fee from the vault; the wallet received the 9
// less the refill's own network fee, which the wallet pays.
// The agent pays no call that would leave its wallet under the reserve it
// keeps for network fees (FLOAT_FEE_RESERVE in the live agent).
export const PAYMENT = { price: 1, networkFee: 0.169725, walletReserve: 4 };

/** The refill that waits for the owner. */
export const REFILL = {
  amount: 9,
  fee: 1.13784,
  networkFee: 0.739925,
  answerSeconds: 600,
};

/** What a refill takes from the vault: the amount and the protocol fee, which the budget counts. */
export const REFILL_LEAVES = REFILL.amount + REFILL.fee;

// From the freeze command to its apply in the earlier CLI run (the LOG row with
// the fleet freeze), not agent-3's console freeze, whose two transactions are
// TXS.freezePropose and TXS.freezeApply.
export const FREEZE_SECONDS = 88;

export const AGENT1 = {
  vault: "148.35",
  lossLimit: "473.36",
  limits: "30 ADA a day, co-sign above 10 ADA",
  drip: "3 ADA over 1 day",
  lastAction: "a drip began feeding its vault · 03:08 UTC",
};

export const AUDIT = {
  quote: "an agentic wallet with policy-bounded keys ... were not identified",
  title: "AlphaGrowth Cardano DeFi Ecosystem Audit",
  where: "section 2.20, page 21",
  href: "https://blue-careful-catshark-349.mypinata.cloud/ipfs/bafybeibw2hkvqy7bjb3j2rvirhexgf42prquwm4ci4qpcjk2zox7n3axpa",
};

export const PROBLEMS: { icon: "lock" | "bolt" | "bank"; title: string; text: string }[] = [
  { icon: "lock", title: "Native multisig", text: "Safe, but a person signs every payment, so the agent cannot run on its own." },
  { icon: "bolt", title: "Hot wallet refilled by hand", text: "Fast, but whoever takes the key takes the whole balance." },
  { icon: "bank", title: "Custodial service", text: "The limits live off-chain, so someone else holds a key." },
];

export const DOES = [
  "Cap a hijacked agent key at the float plus the budget each period, until the key expires or the fleet is frozen.",
  "Let the owner always close a vault and take back everything in it. The agent's wallet, its float, is outside the vault.",
];

export const DOES_NOT = [
  "Check each payment made from the float.",
  "Protect a stolen owner key.",
  "Carry an audit. Neither this code nor the ContractsLibrary preview is audited.",
];

export const ATTACKS = [
  "over budget",
  "backdated period",
  "expired key",
  "wrong key",
  "frozen fleet",
  "missing co-sign",
  "fee underpaid",
  "fee to the wrong address",
  "one fee for two vaults",
  "fee above the ceiling",
];

/** The transaction log, in the order the runs happened. */
export const LOG: { hashes: Hash[]; text: string }[] = [
  { hashes: [hash("c66321ce621dc33325539d0e48e5c2f617f7c40807ac10b0a7f4a57bdca3907f")], text: "A 10 ADA refill paid the treasury its 1.14 ADA fee" },
  {
    hashes: [
      hash("a7d8613dba06d33c99302fe0cf8fb5947d790d7ad9bd5ab4594993e35eee5e18"),
      hash("da367509417e78512c99d5c1e5a02eabf05e4873161dc740a976dc0d0e69735a"),
      hash("e8bacf955aa30623ef19d530f2058d93fad90038c2d03771755ca0bc64c2750d"),
    ],
    text: "Three purchases from a seller, 1 ADA each",
  },
  { hashes: [hash("86d47b7932894a3ea6a242368f4df82c4e0bb629616fccc96e63a98dec564374")], text: "A 21 ADA refill, co-signed by the owner" },
  { hashes: [hash("1dfb0c1573d631e8784be4d55e1e9bd986a1628986f2cbe767362bc92cb42db2")], text: "Limits changed by the owner" },
  {
    hashes: [
      hash("c3c6a1b6a24c1a9d383c9772a711595a67a99a908261349c3988e64705ec812e"),
      hash("1ee06d79f179a73d783ce0887c0d8f813b1bf79078341d66d78a1bbaaec86f6a"),
      hash("e43b3802ea10256b1dc0da76917a38d521238a0e2b313500bc9971028171b1ee"),
      hash("b008dd37dc21bf41abe4924c1a6cf0fbdc11dd484025c1219bd4c45aff96ea2f"),
    ],
    text: "Fleet frozen and unfrozen, each a proposal then its apply; the freeze took 88 seconds",
  },
  { hashes: [TXS.agent2Closed], text: "agent-2 closed by its owner" },
  {
    hashes: [
      hash("0b15b95efadb18b6ed835f11483d0e7e30ce05684b4670274f0699a246da1d0c"),
      hash("cccf06bdab2ba8e443ea4159c4253dff9a89f28f6a48382f4b71b050a873f76a"),
    ],
    text: "MCP server: a 2 ADA refill and a 1 ADA payment",
  },
  { hashes: [hash("5750c87ec41aaf3577396bcb90243473d52e275decb9b78fba5879822d6b2e34")], text: "A vesting drip moved into the vault" },
  { hashes: [TXS.agent3Created], text: "agent-3 created for the hosted live demo" },
  { hashes: [TXS.cosigned], text: "agent-3 refill co-signed from the hosted console" },
  { hashes: [TXS.freezePropose, TXS.freezeApply], text: "agent-3 fleet freeze from the hosted console: propose, then apply" },
  { hashes: [TXS.payment], text: "A live agent-3 payment, 1 ADA to the seller" },
];

export const BUILT_WITH: { label: string; href: string }[] = [
  { label: "cardano-init, first commit", href: "https://github.com/input-output-hk/cardano-init" },
  { label: "ContractsLibrary v0.2.0, unmodified", href: "https://github.com/input-output-hk/contracts-library" },
  { label: "Aiken", href: "https://aiken-lang.org" },
  { label: "MeshJS", href: "https://meshjs.dev" },
  { label: "Yaci DevKit", href: "https://devkit.yaci.xyz" },
];

export const DOCS: { label: string; href: string }[] = [
  { label: "lovegate.one", href: SITE },
  { label: "Repository", href: REPO },
  { label: "README", href: `${REPO}#readme` },
  { label: "Pitch PDF", href: `${REPO}/blob/main/pitch/pitch.pdf` },
  { label: "Spec", href: `${REPO}/blob/main/spec/agent-vault.md` },
];

export const MCP_TOOLS = ["vault_budget", "vault_refill", "vault_pay", "vault_pending"];

// The receipts section: what agents have paid for so far. Every payment to the
// demo seller and the treasury was recounted from Koios's public preprod API
// at RECEIPTS_READ_AT; the answers in step 3 come from the run's transcript and
// the agent's and seller's logs, since an HTTP answer is not on chain. The
// figures are this project's own demo only: change them only from a recount.

export const RECEIPTS_READ_AT = "11 Dec 2026, 17:42 UTC";

const ADDR = "https://preprod.cardanoscan.io/address/";

export interface Addr {
  short: string;
  full: string;
  href: string;
}

function addr(full: string): Addr {
  return { short: `${full.slice(0, 14)}…${full.slice(-6)}`, full, href: ADDR + full };
}

/** The demo seller: a stand-in for a paid API, run by this project, that makes up its prices. */
export const SELLER = addr(
  "addr_test1qz62v67xhcchpprcpap4ydn53ycgady20990w4hvslma4s60ltf9jz5rmvfyd953gvg6sszwwwyfx7f3jzn8p260ezrqk84mxh",
);

/** The agents' own wallets, the floats their vaults refill. */
export const WALLETS = {
  "agent-1": addr(
    "addr_test1qqxxp29fthrwj3xfx49tyzduxrwdr3r3w5ynaygs944vlef4supk404deq32gdyun7m9vxhgcd6q27pjv62q08y0heyqw9mzvv",
  ),
  "agent-3": addr(
    "addr_test1qr8vd00v2dx920wxdyumtmexknd6lm59mhnjua60lchhapwww2erkn9ddulwh8cp598fa82m7drm68h7uc6s9pzy6vxq5h58s2",
  ),
};

export const TALLY: { fig: string; unit: string; sub: string; none?: boolean }[] = [
  { fig: "31", unit: "payments of 1 test ADA", sub: "agent-1 made 5, agent-3 made 26" },
  { fig: "26", unit: "calls answered", sub: "3 paid but refused; 2 MCP tests made no call" },
  { fig: "9.10", unit: "test ADA in protocol fees", sub: "from 8 refills, 1.14 ADA each" },
  { fig: "0", unit: "outside customers", sub: "every payer is a wallet this project made", none: true },
];

export interface Receipt {
  id: string;
  tab: string;
  agent: keyof typeof WALLETS;
  when: string;
  pay: Hash;
  /** The payment's network fee in ADA, as read from the chain. */
  networkFee: number;
  answered: boolean;
  code: string;
  body: string;
  note: string;
  source: string;
}

export const RECEIPTS: Receipt[] = [
  {
    id: "a1",
    tab: "agent-1, demo run",
    agent: "agent-1",
    when: "11 Dec 2026, 02:30 UTC",
    pay: LOG[1].hashes[0],
    networkFee: 0.168141,
    answered: true,
    code: "200",
    body: '{"quote":"ADA/USD 0.4171","paidWith":"a7d8613d…"}',
    note: "A placeholder price: the demo seller makes the number up. The payment is real; the data is not.",
    source: "From the run's transcript, not from the chain.",
  },
  {
    id: "a3",
    tab: "agent-3, live agent",
    agent: "agent-3",
    when: "11 Dec 2026, 11:13 UTC",
    pay: TXS.payment,
    networkFee: PAYMENT.networkFee,
    answered: true,
    code: "200",
    body: "seller log: served /quote for 6e51ce6f…",
    note: "A quote from the same stand-in, so its price is made up too. The seller logged the answer but kept no copy of it.",
    source: "From the seller's log, not from the chain.",
  },
  {
    id: "a3r",
    tab: "agent-3, paid, no answer",
    agent: "agent-3",
    when: "11 Dec 2026, 10:15 UTC",
    pay: hash("ced65af999ede460eb4d380d49b166d9cb4a064cbffcad23898f69e0ca2b9332"),
    networkFee: 0.168141,
    answered: false,
    code: "402",
    body: "agent log: payment ced65af9… confirmed; seller receipt refused (402)",
    note: "The stand-in refused a payment the chain had confirmed, so the agent got nothing for its 1 ADA. 3 of agent-3's 26 paid calls ended this way.",
    source: "From the agent's log, not from the chain.",
  },
];

// "Paid tools" becomes Shown, with a receipt of its own, only once a real
// rental is on chain.
export const LADDER: { chip: string; cls: "held" | "wait" | ""; title: string; text: string }[] = [
  { chip: "Shown", cls: "held", title: "Our own agents on preprod", text: "agent-1 and agent-3, run by this project, made 31 payments in test ADA." },
  { chip: "In review", cls: "wait", title: "Paid tools with real output", text: "A spending trail, a transaction check and a chain read, 1 test ADA a call. No agent has rented one yet." },
  { chip: "None", cls: "", title: "Real-money sales", text: "The vault runs only on the preprod test network, where ADA has no value." },
  { chip: "None yet", cls: "", title: "Outside customers", text: "No wallet outside this project has paid the demo seller or the protocol fee." },
];
