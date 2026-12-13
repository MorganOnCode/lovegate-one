---
name: lg1-agent
description: Use LG1 by Lovegate (https://lovegate.one) to give an AI agent a Cardano preprod wallet, read balances and spend test ADA within set limits. Preprod test ADA only, never mainnet.
---

# LG1 agent skill

LG1 by Lovegate gives each AI agent its own spending allowance on Cardano.
The owner sets how much the agent may spend, how often and until when, and the vault's on-chain scripts refuse anything else.
This file is everything an agent needs: plain HTTP calls and one small Node script. No repository checkout, `just` or build is needed.

## Rules for the agent

1. Use the Cardano **preprod** test network only. Every address you send to must start with `addr_test1`. Never touch mainnet or real money.
2. Your recovery phrase (mnemonic) stays on your machine, in `lg1-agent.key`. Never print it, paste it into a chat, send it to an API or commit it. LG1's API refuses any request that carries one.
3. Show the person your wallet address, so they can see and fund it.
4. Stay inside the spending limits in step 4. Ask the person before any payment above them.

## Quick facts

| What | Value |
|------|-------|
| Site and API | `https://lovegate.one`, API under `https://lovegate.one/api` |
| Network | Cardano preprod (network id 0) |
| Judges' demo wallet | `addr_test1qqds7nlrq0x2yturce4073dm8s77xzde9zgsezxw2wyudu9d0g5yyqtlwkuh3ml86287jxk9e97r0yjhk2vyahk5yc8qtgqjpn` |
| Free test ADA | Cardano testnet faucet: https://docs.cardano.org/cardano-testnets/tools/faucet (choose Preprod) |
| See any address | `https://preprod.cardanoscan.io/address/<address>` |
| Read the chain without a key | Koios preprod: `https://preprod.koios.rest/api/v1` |
| Owner app | `https://lovegate.one/app/` (sign in with a CIP-30 wallet such as Lace or Eternl) |

The judges' demo wallet is a funded preprod wallet for general use while judging. Read its balance with the call in step 1.

## 1. Check LG1 and read a balance (no key, no sign-in)

```sh
curl -s https://lovegate.one/api/health
# {"ok":true,"product":"LG1"}

curl -s https://lovegate.one/api/config
# {"product":"LG1","network":"preprod","networkId":0,"chainWrites":true,...}

curl -s -X POST https://preprod.koios.rest/api/v1/address_info \
  -H 'content-type: application/json' \
  -d '{"_addresses":["addr_test1qqds7nlrq0x2yturce4073dm8s77xzde9zgsezxw2wyudu9d0g5yyqtlwkuh3ml86287jxk9e97r0yjhk2vyahk5yc8qtgqjpn"]}'
# [{"address":"addr_test1qqds7...","balance":"10001305930",...}]   balance is in lovelace: 1 ADA = 1,000,000 lovelace
```

An address with no funds yet returns `[]`.

Worst case for a vault with given limits, in ADA (what the owner could lose before the key expires):

```sh
curl -s "https://lovegate.one/api/loss-limit?maxSpendAda=30&periodHours=24&expiryDays=7&floatAda=0&now=$(date +%s000)"
# {"lovelace":"...","ada":"..."}
```

## 2. Make your own preprod wallet

You need Node.js 18 or later. In an empty folder:

```sh
npm init -y >/dev/null && npm install @meshsdk/core@2.0.1
```

Save this as `lg1-agent.mjs`:

```js
// LG1 agent wallet: Cardano preprod only. The mnemonic stays in lg1-agent.key.
import { existsSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { MeshWallet, KoiosProvider, MeshTxBuilder, deserializeAddress } from "@meshsdk/core";

const KEY_FILE = "lg1-agent.key";
const LOG_FILE = "lg1-agent-spends.log";
// Spending limits, in ADA. The person can change them; ask before going above them.
const MAX_PER_PAYMENT = Number(process.env.LG1_MAX_PER_PAYMENT_ADA ?? 5);
const MAX_PER_DAY = Number(process.env.LG1_MAX_PER_DAY_ADA ?? 20);
// A setting that is not a number would turn its limit off (every comparison with NaN is false), so refuse to run.
for (const [name, value] of [["LG1_MAX_PER_PAYMENT_ADA", MAX_PER_PAYMENT], ["LG1_MAX_PER_DAY_ADA", MAX_PER_DAY]]) {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`Refused: ${name} must be a positive number of ADA`);
}
// Koios preprod with no API key (the URL form of this constructor sends an empty key, which Koios refuses).
const provider = new KoiosProvider("preprod");

async function wallet() {
  if (!existsSync(KEY_FILE)) throw new Error("No wallet yet: run `node lg1-agent.mjs new` first");
  const words = readFileSync(KEY_FILE, "utf8").trim().split(/\s+/);
  const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await w.init();
  return w;
}

// Read straight from Koios: the provider's own UTxO lookup answers [] on any error, which would read as an empty wallet.
async function lovelaceAt(address) {
  const res = await fetch("https://preprod.koios.rest/api/v1/address_info", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ _addresses: [address] }),
  });
  if (!res.ok) throw new Error(`Koios answered ${res.status}; try again shortly`);
  const [info] = await res.json();
  return BigInt(info?.balance ?? 0);
}

function spentToday() {
  if (!existsSync(LOG_FILE)) return 0;
  const since = Date.now() - 24 * 60 * 60 * 1000;
  return readFileSync(LOG_FILE, "utf8").trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line)).filter((s) => s.at >= since).reduce((sum, s) => sum + s.ada, 0);
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "new") {
  if (existsSync(KEY_FILE)) throw new Error(`${KEY_FILE} already exists; it holds this agent's key`);
  writeFileSync(KEY_FILE, MeshWallet.brew().join(" ") + "\n", { mode: 0o600 });
  const address = await (await wallet()).getChangeAddress();
  console.log(JSON.stringify({ address, keyHash: deserializeAddress(address).pubKeyHash }));
} else if (cmd === "address") {
  const address = await (await wallet()).getChangeAddress();
  console.log(JSON.stringify({ address, keyHash: deserializeAddress(address).pubKeyHash }));
} else if (cmd === "balance") {
  const address = args[0] ?? (await (await wallet()).getChangeAddress());
  const lovelace = await lovelaceAt(address);
  console.log(JSON.stringify({ address, lovelace: lovelace.toString(), ada: Number(lovelace) / 1e6 }));
} else if (cmd === "pay") {
  const [to, adaText] = args;
  const ada = Number(adaText);
  if (!to?.startsWith("addr_test1")) throw new Error("Refused: preprod addresses start with addr_test1");
  if (!(ada >= 1)) throw new Error("Refused: pay at least 1 ADA");
  if (ada > MAX_PER_PAYMENT) throw new Error(`Refused: ${ada} ADA is above the ${MAX_PER_PAYMENT} ADA per-payment limit; ask the person`);
  if (spentToday() + ada > MAX_PER_DAY) throw new Error(`Refused: this would pass the ${MAX_PER_DAY} ADA daily limit; ask the person`);
  const w = await wallet();
  const from = await w.getChangeAddress();
  const tx = new MeshTxBuilder({ fetcher: provider })
    .txOut(to, [{ unit: "lovelace", quantity: String(Math.round(ada * 1e6)) }])
    .changeAddress(from)
    .selectUtxosFrom(await w.getUtxos());
  const txHash = await w.submitTx(await w.signTx(await tx.complete()));
  appendFileSync(LOG_FILE, JSON.stringify({ at: Date.now(), to, ada, txHash }) + "\n");
  console.log(JSON.stringify({ txHash, explorer: `https://preprod.cardanoscan.io/transaction/${txHash}` }));
} else {
  console.log("Usage: node lg1-agent.mjs new | address | balance [address] | pay <addr_test1...> <ada>");
}
```

Then:

```sh
node lg1-agent.mjs new
# {"address":"addr_test1q...","keyHash":"<56 hex characters>"}
```

Tell the person this address. It is empty until funded.

## 3. Get test ADA

Ask the person to open the faucet, https://docs.cardano.org/cardano-testnets/tools/faucet, choose **Preprod**, and paste your address. Test ADA is free and has no value.
While judging, the person who holds the judges' demo wallet (`addr_test1qqds7...tgqjpn` above) can instead send test ADA from it straight to your address.
Check it arrived (it usually takes under a minute):

```sh
node lg1-agent.mjs balance
```

## 4. Spend within your limits

```sh
node lg1-agent.mjs pay addr_test1qqds7nlrq0x2yturce4073dm8s77xzde9zgsezxw2wyudu9d0g5yyqtlwkuh3ml86287jxk9e97r0yjhk2vyahk5yc8qtgqjpn 2
# {"txHash":"...","explorer":"https://preprod.cardanoscan.io/transaction/..."}
```

The script refuses, before signing anything:

- any address that is not a preprod address (`addr_test1...`);
- a payment above 5 ADA (`LG1_MAX_PER_PAYMENT_ADA`);
- a payment that would take the last 24 hours past 20 ADA (`LG1_MAX_PER_DAY_ADA`).

These limits live on your machine. For limits nobody can lift, including you, connect your wallet to an LG1 vault (step 5): the vault's on-chain scripts then enforce the owner's allowance, ask-first amount and key expiry.

## 5. Connect to an LG1 vault

1. Run `node lg1-agent.mjs address` and give the person both values: `address` and `keyHash`.
2. The person opens https://lovegate.one/app/, signs in with their own Cardano wallet, opens **Agents** and adds you with a name (lowercase letters, numbers and hyphens), your `keyHash`, and your `address` as the float address.
3. The app shows a one-time agent token. The person gives it to you. Keep it like a password: it names your vault, but it cannot move funds by itself.
4. Once the owner has funded your vault, read your vault's on-chain record and limits:

```sh
curl -s https://lovegate.one/api/agent/deployment -H "Authorization: Bearer $LG1_AGENT_TOKEN"
# 200 {"record":{"network":"preprod","protocol":{...},"fleet":{...},"vaults":[{"name":...,"maxSpend":...,"interval":...,"cosignAbove":...,"expiresAt":...}]}}
# 401 {"error":"That token does not match an agent"}
# 404 {"error":"Fund the vault before connecting the agent"}
```

In the vault record, `maxSpend` is the most you may draw per `interval` (milliseconds), in lovelace; `cosignAbove` is the amount above which the owner must co-sign; `expiresAt` is when your key stops working (POSIX milliseconds).

Refills from the vault into your wallet run through LG1's MCP server, which builds the vault transaction, signs it with your key and, above the ask-first amount, sends it to the owner with `POST https://lovegate.one/api/approvals` (same bearer token). The owner approves it in the app. That server currently runs from the project's source.

## Errors you may see

| Answer | Meaning |
|--------|---------|
| `400 {"error":"The server does not take a key"}` | You sent a mnemonic or key field. Never do that. |
| `401 {"error":"Sign in with your wallet"}` | That call is for the owner's signed-in app, not for agents. |
| `401 {"error":"That token does not match an agent"}` | The agent token is wrong or was replaced. Ask the owner for a new one. |
| `Refused: ...` from the script | A limit stopped the payment before signing. Nothing was sent. |
