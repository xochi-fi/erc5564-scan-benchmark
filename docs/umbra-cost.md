# Umbra cost

What does an Umbra stealth payment cost against an ERC-5564 one, per chain, and why?

Umbra is no cheaper in gas. Its one-call ETH send uses 10-16k more gas than an ERC-5564 announce plus a separate transfer, because a contract sending ETH to an empty address pays the 25,000 new-account charge that a top-level transfer skips. Token payments come out about even: Umbra escrows the tokens in its contract, ERC-5564 transfers them straight to the stealth address. Most of what users pay through Umbra is not gas. On Arbitrum, OP Mainnet and Base, the 0.00003 ETH toll plus the relayer's fee costs 40 times (Arbitrum) to over 5,000 times (OP Mainnet) as much as the gas for an entire ERC-5564 round trip. "Super cheap" describes L2 gas, not Umbra's design. Umbra's real advantage is the in-protocol relayer: the recipient withdraws tokens without holding ETH and without a funding transfer that links the stealth address.

<!-- generated:umbra-cost -->
| Chain | Gas price now | Umbra send, ETH | Umbra send, token | Umbra toll | Umbra withdraw, relayed | Relayer fee charged (stablecoins) | ERC-5564 send, ETH | ERC-5564 send, token | ERC-5564 token spend, funded |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Ethereum | 0.4900 gwei | 62,002, $0.0430 (16) | 83,867, $0.0581 (44) | $0 | 70,625, $0.0490 (60) | $0.0661 (60) | 50,145, $0.0348 (20) | 94,645, $0.0656 (40) | 78,244, $0.0542 |
| Arbitrum One | 0.0200 gwei | 62,302, $0.0018 (20) | 79,833, $0.0023 (40) | $0.0425 | 71,228, $0.0020 (60) | $0.15 (57) | 72,518, $0.0021 (5) | 88,322, $0.0025 (14) | 78,557, $0.0022 |
| OP Mainnet | 0.0001 gwei | 62,062, $2.0e-5 (40) | 64,960, $2.2e-5 (20) | $0.0425 | 75,277, $2.6e-5 (60) | $0.20 (60) | - | 79,234, $2.9e-5 (2) | 78,155, $1.5e-5 |
| Polygon PoS | 325.0000 gwei | 65,410, $0.0013 (54) | 109,213, $0.0021 (6) | $0.0030 | 90,157, $0.0018 (59) | $0.0066 (53) | 52,582, $0.0010 (2) | 102,268, $0.0020 (7) | 94,955, $0.0019 |
| Base | 0.0062 gwei | 62,062, $5.5e-4 (2) | 83,591, $7.3e-4 (3) | $0.0425 | 70,331, $6.2e-4 (3) | $0.15 (3) | 50,525, $4.5e-4 (11) | 86,264, $7.6e-4 (49) | 78,155, $6.8e-4 |
<!-- /generated:umbra-cost -->

<!-- generated:umbra-cost-round-trip -->
| Chain | Umbra: send + toll + relayer fee | ERC-5564: send + funded spend | Umbra toll + relayer margin over gas | One-call ETH send minus two-transaction ERC-5564 send |
| --- | ---: | ---: | ---: | ---: |
| Ethereum | $0.12 | $0.12 | $0.0172 | +11,857 gas |
| Arbitrum One | $0.19 | $0.0047 | $0.19 | +10,218 gas |
| OP Mainnet | $0.24 | $4.4e-5 | $0.24 | +10,768 gas |
| Polygon PoS | $0.0118 | $0.0038 | $0.0079 | +16,097 gas |
| Base | $0.19 | $0.0014 | $0.19 | +12,025 gas |
<!-- /generated:umbra-cost-round-trip -->

<!-- generated:umbra-cost-facts -->
- Prices: Chainlink ETH $1,415.04, POL $0.0601 on 2026-12-08. Cells give median gas per payment, its fee at today's gas price, and the transactions behind it.
- Ethereum: Umbra sends 2026-12-01 to 2026-12-07, withdrawals 2026-11-24 to 2026-12-07 (60 of 60 relayed; fee tokens USDT, USDC, DAI), ERC-5564 announcements 2026-10-04 to 2026-11-26; toll 0.000000 ETH.
- Arbitrum One: Umbra sends 2026-08-27 to 2026-12-04, withdrawals 2026-08-13 to 2026-12-04 (60 of 60 relayed; fee tokens USDC, USD₮0, USDG), ERC-5564 announcements 2026-02-21 to 2026-11-10; toll 0.000030 ETH.
- OP Mainnet: Umbra sends 2026-01-04 to 2026-11-06, withdrawals 2025-09-04 to 2026-06-24 (60 of 60 relayed; fee tokens DAI, USDC, USDT), ERC-5564 announcements 2026-07-17 to 2026-07-20; toll 0.000030 ETH.
- Polygon PoS: Umbra sends 2026-07-12 to 2026-12-07, withdrawals 2025-02-17 to 2026-12-07 (59 of 60 relayed; fee tokens USDC, WETH, USDT0), ERC-5564 announcements 2026-04-25 to 2026-10-21; toll 0.050000 POL.
- Base: Umbra sends 2026-11-09 to 2026-11-20, withdrawals 2026-11-09 to 2026-11-20 (3 of 3 relayed; fee tokens USDC), ERC-5564 announcements 2026-06-17 to 2026-11-25; toll 0.000030 ETH; Umbra logs only back to block 54,046,305, where keyless publicnode's archive ends (Pocket's quota ran out first).
<!-- /generated:umbra-cost-facts -->
- Fees are repriced at each chain's gas price on the run day (median of 1,024 blocks) and, on OP Mainnet and Base, the L1 data fee the same calldata pays today, so rows from different months compare. Arbitrum gas includes its L1 component at the time the transaction ran.
- ERC-5564 send: a direct `announce` plus a separate plain transfer (gas from [stealth-gas](stealth-gas.md), measured 2026-11-28), or the whole transaction when another contract (a smart account or a batching contract) announced and paid in one call. Funded spend: 21,000 to send the stealth address ETH, then an ERC-20 transfer. That spend links the address to whoever funded it; unlinked routes and their cost are in [stealth-gas](stealth-gas.md).
- The Arbitrum, OP Mainnet and Polygon ERC-5564 cells rest on 19, 2 and 9 transactions: every announcement on those chains. Base's Umbra cells rest on 3-5 transactions (see above).

## Why

<!-- generated:umbra-cost-shape -->
| Call | Transactions | Payments per tx | Execution gas per payment | Calldata bytes (non-zero) | Event data bytes per payment | Logs per tx |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Umbra sendEth | 132 | 1 | 62,062 | 132 (93) | 96 | 1 |
| Umbra sendToken | 113 | 1 | 83,591 | 164 (112) | 96 | 2 |
| Umbra withdrawTokenOnBehalf | 242 | 1 | 73,075 | 260 (151) | 32 | 3 |
| Umbra withdrawToken (stealth address pays) | 1 | 1 | 70,845 | 68 (44) | 32 | 3 |
| ERC-5564 announce (direct) | 95 | 1 | 29,133 | 324 (92) | 256 | 1 |
| ERC-5564 announce inside another call | 55 | 1 | 94,645 | 580 (159) | 256 | 3 |
<!-- /generated:umbra-cost-shape -->

- One call vs two. `sendEth` moves ETH from inside a contract, so it pays 9,000 for the value transfer and 25,000 for creating the account, against 21,000 for a second transaction. With tokens, one call saves the second transaction's 21,000 base, but `sendToken` spends the saving on escrow: `transferFrom` into Umbra, then a fresh `tokenPayments` slot (about 22,100). The withdrawal clears the slot and moves the tokens again.
- Event and calldata size. Umbra's `Announcement` carries 96 bytes of data (amount, `pkx`, ciphertext) and three topics. An ERC-5564 announcement carries 256: ABI offsets and lengths, a 33-byte ephemeral key, and metadata that repeats the token and amount the transfer already shows. The extra 160 log bytes at 8 gas each and the extra calldata come to about 2,000 gas, 3-4% of a payment. On OP-stack chains the larger calldata also raises the L1 data fee, but each transaction's fee stays under $0.00002.
- Toll and relayer. Umbra charges the toll in the send's `msg.value`. Its relayer submits `withdrawTokenOnBehalf` and takes `sponsorFee` in the token. All but one of the 306 sampled withdrawals were relayed. On Arbitrum, OP Mainnet and Base the relayer charges $0.15-0.20, while the gas it pays costs under a tenth of a cent. On Ethereum and Polygon the fee sits close to its gas cost.
- L2 data fees. A two-transaction ERC-5564 send pays the L1 data fee twice. At today's blob prices that is under $0.00002 per transaction on Base and OP Mainnet, too small to change the ranking.

## For Xochi

1. Charge no toll and relay at cost. That alone beats Umbra by the "toll + relayer margin" column: $0.19-0.24 per token payment on Arbitrum, OP Mainnet and Base, $0.008 on Polygon, $0.02 on Ethereum.
2. Send ETH as two transactions. A one-call ETH send through a contract costs 10-16k gas more because of the new-account charge (last column). For tokens, one call can pay off, but only without Umbra's escrow: `transferFrom` the sender straight to the stealth address and announce in the same call. That saves the second transaction's 21,000 base less the allowance update, about 15,000 gas, after a one-time approval. This is an estimate; no such contract carries traffic to measure.
3. Keep the announcement compact: 33-byte key, a 1-byte view tag, no repeated token and amount. This saves about 2,000 gas per payment. Worth doing, but Umbra's price does not come from here.
4. Sponsor spends without a linking funding transfer: a relayer or paymaster that takes its fee in the token, as Umbra's does, but at gas cost. The funded spend in the table is the cheapest ERC-5564 route, and it is the one that links.

```sh
bun run umbra-cost            # newest 60 Umbra sends, 60 withdrawals and up to 60 ERC-5564 announcements per chain; keyless RPC, about 30 min
bun run tables                # regenerates the tables above from data/umbra-cost/
```
