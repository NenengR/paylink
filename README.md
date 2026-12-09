# PayLink: Stablecoin Payment Links on Aevum

PayLink is a payment link app for small merchants and freelancers on the QDay Aevum testnet (chain `44005`). A seller creates a link with a fixed price in tUSD8, shares it, and a buyer pays it once, in full, with a standard wallet transaction or with a gasless signature. The money goes straight to the seller. No bank account, no fixed merchant address, no invoice software.

Built for the Aevum Builder Challenge #1 on DoraHacks. Prize pool $1,500 USDT. Submission deadline: 11 December 2026, 15:00 WIB (08:00 UTC).

## The problem

A warung owner, a food seller, or a freelance designer who wants to accept stablecoins has to do too much: deploy or configure a contract, quote a price off chain, check every payment by hand, and explain gas to every buyer. The starter kit checkout fixed the merchant address at deploy time and did not check the amount on chain, so a dust payment of 0.000001 tUSD8 could mark an order as paid.

PayLink fixes that in the contract. Each link carries its own merchant and its own exact price, and the contract rejects any payment with the wrong amount, any second payment, any payment after expiry, and any payment to a cancelled link.

## What PayLink does

- Create a payment link: title, amount in tUSD8, merchant address, optional expiry (no expiry, 1 hour, 24 hours, 7 days). The link ID is unguessable.
- Pay a link in two ways: standard (approve, then pay, buyer pays gas) or gasless (buyer signs an EIP-3009 authorization off chain, the relayer submits it, buyer needs no tQDAY).
- Merchant dashboard: every link you created, with status Open, Paid, Cancelled, or Expired, and the total you received.
- On-chain receipt: link ID, payer, amount, transaction hash, block, and explorer link. A receipt is only shown when the transaction really emitted a `Paid` event for that link.
- Cancel a link before it is paid (creator or merchant only).

## Architecture

```
Seller (browser wallet)
  |
  | createLink(title, amount, merchant, expiresAt)
  v
PayLink contract (Aevum testnet, chain 44005, tUSD8)
  |  LinkCreated / Paid / LinkCancelled events
  v
Next.js web app (/paylinks)
  |  reads links and payments with getLogsChunked (max 1,000 blocks per call)
  |  standard pay: approve + pay
  |  gasless pay: sign EIP-3009 -> POST /api/relay -> payWithAuthorization
  v
Buyer (browser wallet, or a signed message only)
  |
  v
Merchant receives tUSD8 directly, no escrow, no intermediary custody
```

Components:

| Part | File | Role |
|---|---|---|
| PayLink contract | `contracts/src/PayLink.sol` | Links, exact-amount payment, expiry, cancel, events. Merchant is per link, not fixed at deploy time. |
| Starter Checkout | `contracts/src/Checkout.sol` | Unchanged. Kept for reference and for the original checkout page. |
| Shared package | `packages/aevum/` | Chain config (44005), tUSD8 ABI, PayLink ABI, EIP-3009 typed data, `getLogsChunked`. |
| Web app | `web/` | Next.js 16, wagmi + RainbowKit. Pages: `/paylinks`, `/paylinks/[linkId]`, `/paylinks/[linkId]/receipt`. |
| Gasless relayer | `web/src/app/api/relay/route.ts` | Accepts `linkId` for PayLink and `orderId` for Checkout. For PayLink it reads the price from `linkOf` on chain and refuses any other amount. It simulates before sending, skips paid links, and rate limits per IP and per payer. |
| Tests | `contracts/test/PayLink.t.sol` | 18 tests. `contracts/test/Checkout.t.sol` is unchanged (11 tests). |

How payment works:

Standard (two transactions, buyer pays gas):

```
buyer -- approve(PayLink, amount) --> tUSD8
buyer -- pay(linkId, amount) ------> PayLink -- transferFrom --> merchant
```

Gasless (one signature, buyer needs no tQDAY):

```
buyer  -- signs ReceiveWithAuthorization(from, to=PayLink, value, validAfter, validBefore, nonce) -- off chain
relayer -- payWithAuthorization(linkId, from, amount, ..., v, r, s) --> PayLink
          PayLink -- receiveWithAuthorization --> tUSD8 --> PayLink --> merchant
```

The signed nonce must equal `PayLink.authorizationNonce(linkId)`. That binds the signature to one link, so a relayer cannot reuse it for another link. `receiveWithAuthorization` (not `transferWithAuthorization`) means only PayLink can pull the funds, so nobody can front-run the signature into a plain transfer.

## Contract addresses

tUSD8 on Aevum testnet: [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483), 6 decimals, EIP-2612 permit and EIP-3009, EIP-712 domain name `tUSD8`, version `2`.

| Network | PayLink | Token |
|---|---|---|
| Aevum testnet (44005) | `0x1e63C2320894c557DfC5cC1a5AAA45ffc8B4A5d2` (deployed 10 Dec 2026, tx `0xa3b337b1f704a61e33ac8d1c10acccb8332b00df26314eeacbea958cd6a7d735`, block 5314024) | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` |

Test wallet for the Aevum deployment (chosen by the project owner, 3 Dec 2026): the VIBE wallet address `0xead79bab02be9a22d78be6f4dab3e85d5ae3505e`. This is the faucet recipient and the merchant address for demo links. Balance checked 3 Dec 2026, 18:09-18:12 WIB, at block `0x48b8a6` (4,765,862): 0 tQDAY, 0 tUSD8, nonce 0. The address has never been used on Aevum testnet, so it must be funded from a faucet before any deploy. No private key is stored in this repo.
| Local fork (440050) | TBD, printed by `DeployPayLink.s.sol` | Real tUSD8 (forked state) |
| Anvil local (31337) | Example from a verified local run: `0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0` (Fase 2 E2E, 3 Dec 2026) | MockUSD8 `0x5FbDB2315678afecb367f032d93F642f64180aa3` (same run) |

The anvil addresses above change on every fresh anvil run. They are examples from a verified run, not fixed addresses. Do not use them on Aevum testnet. The testnet address, deploy block, and the exact commit deployed must be filled in here before submission, because the explorer verifier is not working yet (see Known limitations).

Verified local example (Fase 2, anvil): link "Kopi susu gula aren", 5 tUSD8, paid gasless via the relayer, transaction `0xefd0a4ec889e514cf386cec13179476b7633a844c80f98c718bfd2c6829845f6`, merchant received 5,000,000 (5 tUSD8), `isPaid` true.

## Network details

| Item | Value |
|---|---|
| Network | QDay Aevum Testnet |
| Chain ID | `44005` |
| RPC | `https://rpc-test.qday.info` (HTTPS only, no WebSocket) |
| Explorer | https://explorer-test.qday.info |
| Gas token | tQDAY (18 decimals), about 1 gwei. 1 tQDAY covers hundreds of contract calls. |
| EVM version | Shanghai |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483`, 6 decimals |
| Multicall3 | `0xcA11bde05977b3631167028862bE2a173976CA11` |

## Quickstart (local, no funds needed)

You need Node 22+, pnpm, and Foundry (`foundryup`).

```bash
git clone --recursive <your-fork-url>
cd paylink
make install          # Solidity libs + JS packages
make check            # build, Shanghai opcode check, unit tests, fork tests
```

Run the whole app against an empty local chain:

```bash
# terminal 1: empty local chain on 127.0.0.1:8545 (chain 31337, Shanghai rules)
make anvil

# terminal 2: deploy PayLink + MockUSD8, deployer gets 1,000 MockUSD8
cd contracts
forge script script/DeployPayLink.s.sol --rpc-url http://127.0.0.1:8545 \
  --broadcast --unlocked --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266

# terminal 3: web app
cp web/.env.example web/.env.local
#   NEXT_PUBLIC_NETWORKS=local
#   NEXT_PUBLIC_PAYLINK_LOCAL=<address printed by the deploy step>
#   RELAYER_PRIVATE_KEY=<an anvil test key, local only>
cd web && pnpm build && pnpm start -p 3000   # http://localhost:3000/paylinks
```

Note: rebuild the web app after every change to `web/.env.local`. `NEXT_PUBLIC_*` variables are inlined at build time, so a build made before the file exists will still say "No PayLink configured".

Run against a local copy of Aevum instead, with the real tUSD8:

```bash
# terminal 1: local copy of Aevum on 127.0.0.1:8555 (chain 440050)
make fork

# terminal 2: deploy PayLink from a throwaway address, give yourself test money
cast rpc anvil_setBalance <throwaway> 0x8ac7230489e80000 --rpc-url http://127.0.0.1:8555
cast rpc anvil_impersonateAccount <throwaway> --rpc-url http://127.0.0.1:8555
cd contracts && forge script script/DeployPayLink.s.sol \
  --rpc-url http://127.0.0.1:8555 --broadcast --unlocked --sender <throwaway>
make deal TO=<your wallet address>   # 100 tUSD8 + 10 tQDAY, on the fork only
```

The fork has its own chain ID (440050) so signatures made there cannot be replayed on the real testnet.

## Get test tokens (Aevum testnet)

- Discord faucet (for Builder Challenge participants): join the [QDay Discord](https://discord.gg/bYPhjmrSfK), react in `#verify`, then run `/faucet <your address>`. You get 1 tQDAY + 5 tUSD8, once per Discord account and once per address. For this project, claim to the VIBE wallet `0xead79bab02be9a22d78be6f4dab3e85d5ae3505e`.
- Web faucet: https://faucet.qday.info. Rules read 3 Dec 2026: 5 tQDAY per claim, once every 24 hours per recipient address, plus a daily total cap (try again the next day UTC if it is reached). No gas is needed, the faucet sends the claim transaction for you and you sign nothing. You may enter any recipient address, but the recipient must hold about 0.0001 ETH, or 1 USDT, or 1 USDC on Ethereum mainnet. The web faucet gives tQDAY only, no tUSD8, so the Discord faucet is the one that supplies the 5 tUSD8 for demo payments.
- Local fork: `make deal TO=<address>` for unlimited test balances. Nothing leaves your machine.

Use a wallet made only for testing. Never paste a private key into chat, an issue, or a committed file.

## Deploy to Aevum testnet

There is no `make deploy-paylink-aevum` target in the Makefile. Deploy PayLink with `forge script` directly, using Foundry's encrypted keystore:

```bash
cast wallet import aevum-deployer --interactive   # paste the key of a TEST wallet
cast wallet address --account aevum-deployer      # fund this address from the faucet

cd contracts
forge script script/DeployPayLink.s.sol \
  --rpc-url https://rpc-test.qday.info \
  --broadcast --legacy --account aevum-deployer
```

Important, read before deploying: `DeployPayLink.s.sol` takes no merchant parameter. Its constructor takes only the token, and the merchant is set per link in `createLink(merchant, amount, expiresAt, title)`. So the deployer is only the signer that pays gas and creates the contract. For this project the deployer is the VIBE wallet `0xead79bab02be9a22d78be6f4dab3e85d5ae3505e`, and demo links must be created with that same address as `merchant`. The signing key for that wallet is held by the project owner in a Google Keep note on InstaBox BABOO. It is not stored on this VM. Deploy was done from BABOO on 10 Dec 2026 using that seed in memory only, and all key material was removed afterwards. See the two realistic options in the Known limitations section.

Record the printed PayLink address and the block number. Then set in `web/.env.local` (and later in Vercel):

```
NEXT_PUBLIC_NETWORKS=aevum
NEXT_PUBLIC_PAYLINK_AEVUM=<address from the deploy step>
NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM=<deploy block>
```

Contract verification: the explorer verifier is not working yet, so `forge verify-contract` will fail for now. Put the contract address and a link to the exact commit in this README and in the submission instead. The command, for when it is back:

```bash
forge verify-contract <address> src/PayLink.sol:PayLink --chain-id 44005 \
  --verifier blockscout --verifier-url https://explorer-test.qday.info/api/
```

## Deploy the web app to Vercel

Deploy the contract first (above), then deploy the web app. No `vercel.json` is needed: the settings below are set in the Vercel dashboard. Do not deploy from a `fork` or `local` configuration online: visitors would get a "Local fork" option that points at their own 127.0.0.1.

Option A, Deploy button (after the repo is public on GitHub):

1. Open the Vercel Deploy button link for your fork, with `root-directory=web` and `project-name=paylink`.
2. Vercel copies the repo and creates a project with Root Directory `web`.
3. Fill in the environment variables in the table below when prompted, then click Deploy.

Option B, by hand:

1. In Vercel, click Add New, then Project, then Import the public GitHub repo.
2. Set Framework Preset to Next.js.
3. Set Root Directory to `web`. Keep the whole repo connected, not just `web/`: the app imports `packages/aevum` through the pnpm workspace, and Vercel reads `pnpm-lock.yaml` at the repo root.
4. Add the environment variables below, then click Deploy.
5. After the first deploy, add the optional variables in Project Settings, then Environment Variables, then redeploy.

Required environment variables:

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_NETWORKS` | `aevum` |
| `NEXT_PUBLIC_PAYLINK_AEVUM` | PayLink address from the testnet deploy step |
| `TRUSTED_IP_HEADER` | `x-vercel-forwarded-for` |

Optional, in Project Settings, then Environment Variables (then redeploy):

| Variable | Value |
|---|---|
| `RELAYER_PRIVATE_KEY` | Turns on gasless payment. A fresh wallet with a little tQDAY, never one that holds anything else, and never an anvil key (the relayer refuses those on Aevum). Mark it Sensitive. |
| `NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM` | Deploy block. The Activity and dashboard pages start scanning there. |
| `NEXT_PUBLIC_CHECKOUT_AEVUM` | Only if you also want the original Checkout page live. Leave it empty for a PayLink-only deployment. |
| `NEXT_PUBLIC_WC_PROJECT_ID` | Enables WalletConnect (mobile wallets). Free at [cloud.reown.com](https://cloud.reown.com). |
| `NEXT_PUBLIC_REPO_URL` | Your repo URL, for the Docs page Source link. |

Rebuild after changing any `NEXT_PUBLIC_*` variable. Those values are inlined at build time, and a redeploy is required for a change to take effect.

The relayer limits live in memory. On Vercel each function instance has its own copy, so they slow down an attacker but do not stop one. Keep only a little tQDAY in the relayer, and move the limits to a shared store (for example Upstash Redis) if the app gets real traffic.

## Tests

```bash
# Unit tests, no network needed: 29/29 pass (18 PayLink + 11 Checkout)
cd contracts && forge test --no-match-path 'test/fork/*'

# Fork tests against the real tUSD8 (needs a reachable RPC, see Known limitations)
make test-fork

# Typecheck and web build
pnpm -r typecheck
pnpm --filter web build
```

PayLink tests cover: correct payment, wrong amount rejected, dust payment rejected, second payment rejected, payment after expiry rejected, payment before expiry accepted, cancel before payment then payment rejected, cancel by merchant accepted, cancel by a stranger rejected, cancel after payment rejected, unknown link rejected, gasless payment by relayer accepted, gasless wrong amount rejected, and gasless replay rejected.

End to end, local anvil plus production web server: 25/25 checks pass (script in the build log, see `workspace/goals/aevum-builder-challenge-paylink/hidden_files/build-log-fase2.md` in the working notes, not in this repo). It covers link creation, standard and gasless payment, relayer dust rejection, double payment revert, cancelled link revert, dashboard event counts, and HTTP 200 on every new page.

## Things that differ from Ethereum

| | What happens | What to do |
|---|---|---|
| Shanghai EVM | Cancun opcodes (`MCOPY`, `TSTORE`/`TLOAD`, blob ops) do not exist. Code compiled for Cancun deploys fine, then reverts with `invalid opcode`. | Keep `evm_version = "shanghai"` in `foundry.toml` (already set). `make build` runs `tools/check-shanghai.mjs` to catch it. Do not use OpenZeppelin `*Transient` contracts. |
| Anvil hides it | A plain `anvil --fork-url` runs Cancun, so bad bytecode passes local tests. | Always add `--hardfork shanghai` (the Makefile does). |
| 1,000-block log limit | `eth_getLogs` over more than 1,000 blocks fails. | Use `getLogsChunked` from `@aevum-kit/aevum`. Store your deploy block and start from there. |
| No WebSocket RPC | `watchContractEvent` over WS will not connect. | Poll over HTTPS (viem default for `http()` transports). |
| Explorer verification | Not working yet. | See Deploy to Aevum testnet. |
| Legacy transactions | The kit scripts and relayer send legacy (type 0) transactions, the same as QDay's own faucet. | `--legacy` in `forge script`, `type: "legacy"` in viem. |

## Project layout

```
contracts/            Foundry project
  src/PayLink.sol       payment links (new in this project)
  src/Checkout.sol      starter kit example contract (unchanged)
  src/mocks/MockUSD8.sol  local tUSD8 stand-in (anyone can mint)
  test/                 unit tests + test/fork (real tUSD8 on a fork)
  script/DeployPayLink.s.sol  deploys PayLink to anvil, a fork, or Aevum
  script/Deploy.s.sol   deploys Checkout (starter kit)
packages/aevum/       chain config, ABIs, EIP-3009 typed data, getLogsChunked
web/                  Next.js app (wagmi + RainbowKit)
  src/app/paylinks/       create a link, merchant dashboard
  src/app/paylinks/[linkId]/  pay a link (standard + gasless)
  src/app/paylinks/[linkId]/receipt/  on-chain receipt
  src/app/checkout/       starter kit checkout (unchanged)
  src/app/receipts/       receipt read from the chain
  src/app/activity/       Paid events, read in 1,000-block chunks
  src/app/api/relay/      gasless relayer (PayLink + Checkout)
  src/lib/paylink.ts      amount parsing, link status, expiry options
examples/             runnable TypeScript scripts (starter kit)
tools/check-shanghai.mjs  fails the build on Cancun-only opcodes
README-starter.md     the original starter kit README, kept for reference
LICENSE, NOTICE.md    MIT license and third-party licenses
```

## Known limitations

- RPC flakiness: on 3 Dec 2026 the Aevum RPC `https://rpc-test.qday.info` timed out repeatedly from our VM (curl 15 s timeout, HTTP 000, and forge fork tests failing with a TLS close error), then answered again at 18:05 WIB with chain ID `0xabe5` (44005) and block `0x48b799`, with about 6 to 7 s latency per call. Curl succeeded while `forge test --match-path 'test/fork/*'` still failed once with a TLS close error, so the RPC is reachable but slow and flaky for some clients. Retry, do not assume a single timeout means the network is down, and do not run fork tests in a tight loop. Re-checked 3 Dec 2026, 18:09-18:12 WIB: one `eth_chainId` call returned empty, the retry at 18:11 WIB returned `0xabe5` (44005), block `0x48b90c` (4,765,964), latency 6 to 11 s. The VIBE wallet balance at that check was 0 tQDAY, 0 tUSD8, nonce 0.
- Testnet deploy needs signing access: the deployer is the VIBE wallet `0xead79bab02be9a22d78be6f4dab3e85d5ae3505e`, whose key is in OKX on the Live Box agusty30 and is not on this VM. Two realistic options. (a) The owner claims the Discord faucet to that address first, then the deploy is run from the Live Box browser or OKX session that holds the key, using the `forge script` command in the Deploy section. (b) The owner supplies a test deployer key through a secure card, it is imported once with `cast wallet import aevum-deployer --interactive`, and only then is the deploy run from this VM. No keystore was created here and no seed or private key was searched for.
- Explorer verification is not working yet. Publish the contract address and the exact commit instead.
- `NEXT_PUBLIC_*` variables are inlined at build time. Rebuild and redeploy after changing them.
- The relayer rate limits live in memory per server instance. See the Vercel section.
- The web UI flow was verified end to end at script and server level against anvil, plus HTTP 200 on every new page. Click-through in a real browser with a wallet still needs a manual pass on a machine with a browser and a test wallet.
- PayLink does not do refunds, partial payments, or multi-token support. A link has one amount, one token (tUSD8), and one merchant.

## Submitting your project

Make it easy for judges to check on-chain activity:

- PayLink address on Aevum testnet (`44005`), with an explorer link, plus the deploy block and the exact commit deployed.
- A few transaction hashes that show the app working (the receipt page and the activity page show them).
- A live Vercel URL and this README.
- A short demo video.

Read the official rules on the DoraHacks challenge page. They win over anything here.

### Licenses and credit

Based on Aevum Starter Kit (MIT, PQA Labs). The original README is kept as `README-starter.md`. The starter kit `LICENSE` file is kept, and third-party licenses are listed in `NOTICE.md`.

- This project is MIT licensed. See [LICENSE](LICENSE).
- Keep the original copyright and license headers in any file copied from another project.
- List third-party dependencies and their licenses in this README or in `NOTICE.md`.

---

MIT licensed, (c) 2026 PQA Labs for the starter kit parts, PayLink additions by the PayLink builders. See [LICENSE](LICENSE). Third-party licenses are listed in [NOTICE.md](NOTICE.md).
