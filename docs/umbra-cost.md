# Umbra cost

What does an Umbra stealth payment cost against an ERC-5564 one, per chain, and why?

<!-- generated:umbra-cost-answer -->
Gas does not explain the price gap. Umbra's one-call ETH send uses 11.9k more gas than an ERC-5564 announce plus a separate ETH transfer (Ethereum), because a contract that sends ETH to an empty address pays the 25,000 new-account charge and a top-level transfer does not. For a token payment and its spend, Umbra (send, then a relayed withdrawal) uses 7% to 9% less gas than ERC-5564 (announce, transfer, then a funded spend) on Ethereum and Arbitrum One. What users pay differs more than gas: Ethereum $0.12 through Umbra against $0.11 for ERC-5564 (1.1x) and Arbitrum One $0.19 through Umbra against $0.0047 for ERC-5564 (41x), at the run day's gas price. The difference is Umbra's toll and its relayer's fee, not gas. OP Mainnet, Polygon PoS and Base lack enough ERC-5564 or Umbra transactions to compare. What Umbra offers that ERC-5564 lacks is the in-protocol relayer: the recipient withdraws tokens without holding ETH and without a funding transfer that links the stealth address.
<!-- /generated:umbra-cost-answer -->

<!-- generated:umbra-cost -->
| Chain | Gas price, run day | Umbra send, ETH | Umbra send, token | Umbra toll | Umbra withdraw, relayed | Relayer fee charged (stablecoins) | ERC-5564 announce + ETH transfer | ERC-5564 announce + token transfer | ERC-5564 ETH send in one contract call | ERC-5564 token send in one contract call | ERC-5564 token spend, funded |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Ethereum | 0.4900 gwei | 62,002, $0.0430 (16) | 83,867, $0.0581 (44) | $0 | 70,625, $0.0490 (60) | $0.0661 (60) | 50,145, $0.0348 (15) | 87,544, $0.0607 (12) | 85,700, $0.0594 (5, small) | 94,645, $0.0656 (28) | 78,244, $0.0542 |
| Arbitrum One | 0.0200 gwei | 62,302, $0.0018 (20) | 79,833, $0.0023 (40) | $0.0425 | 71,228, $0.0020 (60) | $0.15 (60) | 50,551, $0.0014 (2, small) | 88,322, $0.0025 (14) | 72,551, $0.0021 (3, small) | - | 78,557, $0.0022 |
| OP Mainnet | 0.0001 gwei | 62,062, $2.0e-5 (40) | 64,960, $2.2e-5 (20) | $0.0425 | 75,277, $2.6e-5 (60) | $0.20 (60) | - | 87,449, $2.9e-5 (1, small) | - | 71,018, $2.9e-5 (1, small) | 78,155, $1.5e-5 |
| Polygon PoS | 325.0000 gwei | 65,410, $0.0013 (54) | 109,213, $0.0021 (6, small) | $0.0030 | 90,157, $0.0018 (59) | $0.0066 (53) | 52,582, $0.0010 (2, small) | 102,268, $0.0020 (7, small) | - | - | 94,955, $0.0019 |
| Base | 0.0062 gwei | 62,062, $5.5e-4 (2, small) | 83,591, $7.3e-4 (3, small) | $0.0425 | 70,331, $6.2e-4 (3, small) | $0.15 (3, small) | 50,085, $4.4e-4 (7, small) | 86,192, $7.6e-4 (35) | 787,114, $0.0069 (4, small) | 168,782, $0.0015 (14) | 78,155, $6.8e-4 |
<!-- /generated:umbra-cost -->

<!-- generated:umbra-cost-round-trip -->
| Chain | Umbra token payment: send + toll + relayer fee | ERC-5564 token payment: announce + transfer + funded spend | Umbra toll + relayer fee less the relayer's gas | Umbra sendEth less ERC-5564 announce + ETH transfer |
| --- | ---: | ---: | ---: | ---: |
| Ethereum | $0.12 (44) | $0.11 (12) | $0.0172 (60) | +11,857 gas (15) |
| Arbitrum One | $0.19 (40) | $0.0047 (14) | $0.19 (60) | +11,751 gas (2, small) |
| OP Mainnet | $0.24 (20) | $4.3e-5 (1, small) | $0.24 (60) | - |
| Polygon PoS | $0.0118 (6, small) | $0.0038 (7, small) | $0.0079 (53) | +12,828 gas (2, small) |
| Base | $0.19 (3, small) | $0.0014 (35) | $0.19 (3, small) | +11,977 gas (2, small) |
<!-- /generated:umbra-cost-round-trip -->

<!-- generated:umbra-cost-facts -->
- Prices: Chainlink ETH $1,415.04, POL $0.0601 on 2026-12-08. Cells give median gas per payment, its fee at the run day's gas price, and the transactions behind it; "small" marks fewer than 10, kept out of the answer above.
- Plain ETH and ERC-20 transfer gas, and on OP Mainnet and Base their L1 data fee, come from [stealth-gas](stealth-gas.md), measured 2026-11-28. Arbitrum gas includes its L1 component at the time each transaction ran.
- Ethereum: Umbra sends 2026-12-01 to 2026-12-07, withdrawals 2026-11-24 to 2026-12-07 (60 of 60 relayed; fee tokens USDT, USDC, DAI), 60 ERC-5564 announcement transactions 2026-10-04 to 2026-11-26; no toll.
- Arbitrum One: Umbra sends 2026-08-27 to 2026-12-04, withdrawals 2026-08-13 to 2026-12-04 (60 of 60 relayed; fee tokens USDC, USD₮0, USDG), 19 ERC-5564 announcement transactions 2026-02-21 to 2026-11-10, every one on the chain; toll 0.000030 ETH.
- OP Mainnet: Umbra sends 2026-01-04 to 2026-11-06, withdrawals 2025-09-04 to 2026-06-24 (60 of 60 relayed; fee tokens DAI, USDC, USDT), 2 ERC-5564 announcement transactions 2026-07-17 to 2026-07-20, every one on the chain; toll 0.000030 ETH.
- Polygon PoS: Umbra sends 2026-07-12 to 2026-12-07, withdrawals 2025-02-17 to 2026-12-07 (59 of 60 relayed; fee tokens USDC, WETH, USDT0), 9 ERC-5564 announcement transactions 2026-04-25 to 2026-10-21, every one on the chain; toll 0.050000 POL.
- Base: Umbra sends 2026-11-09 to 2026-11-20, withdrawals 2026-11-09 to 2026-11-20 (3 of 3 relayed; fee tokens USDC), 60 ERC-5564 announcement transactions 2026-06-17 to 2026-11-25; toll 0.000030 ETH; Umbra logs only back to block 54,046,305, where the keyless log archive used ends.
<!-- /generated:umbra-cost-facts -->
- ERC-5564 token spend, funded: send the stealth address ETH, then transfer the token. That spend links the address to whoever funded it; unlinked routes and their cost are in [stealth-gas](stealth-gas.md).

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

<!-- generated:umbra-cost-why -->
- One call against two. `sendEth` moves ETH from inside a contract, so it pays 9,000 for the value transfer and 25,000 for creating the account, where a second transaction costs 21,000. With tokens, one call saves the second transaction's 21,000 base, but `sendToken` spends it on escrow: `transferFrom` into Umbra, then a fresh `tokenPayments` slot (about 22,100). The withdrawal clears the slot and moves the tokens again.
- Token sends in one call, gas per payment against a direct announce plus a token transfer. ERC-5564 through a smart account or batcher: Ethereum 94,645 against 87,544 and Base 168,782 against 86,192. Umbra's `sendToken`: Ethereum 83,867 against 87,544 and Arbitrum One 79,833 against 88,322.
- Event and calldata size. Umbra's `Announcement` carries 96 bytes of data (amount, `pkx`, ciphertext) in three topics. A direct ERC-5564 announcement carries a median 256: ABI offsets and lengths, a 33-byte ephemeral key, and metadata that repeats the token and amount the transfer already shows. The extra log bytes cost about 1,280 gas and the extra calldata about 756.
- Toll and relayer. Umbra takes the toll from the send's `msg.value`. Its relayer submits `withdrawTokenOnBehalf` and keeps `sponsorFee` in the token. 242 of the 243 sampled withdrawals were relayed. Relayer fee against the gas it paid, the fee as charged and the gas repriced at the run day's gas price: Ethereum $0.0661 against $0.0490 at 0.4900 gwei (1.4x; withdrawals 2026-11 to 2026-12), Arbitrum One $0.15 against $0.0020 at 0.0200 gwei (74x; withdrawals 2026-08 to 2026-12), OP Mainnet $0.20 against $2.6e-5 at 0.0001 gwei (7,803x; withdrawals 2025-09 to 2026-06) and Polygon PoS $0.0066 against $0.0018 at 325.0000 gwei (3.8x; withdrawals 2025-02 to 2026-12).
- L1 data fees. On OP Mainnet and Base each transaction's L1 data fee at the run day's blob price is a median $1.0e-5, at most $4.5e-5 over 190 transactions. A two-transaction ERC-5564 send pays it twice, which does not change the ranking.
<!-- /generated:umbra-cost-why -->

## For Xochi

The figures above are measured differences. What Xochi would save depends on gas its own contracts and relayer would use, which nothing here measures.

1. Charge no toll, and price relayed spends near the relayer's gas. The "toll + relayer fee less the relayer's gas" column is what Umbra users pay beyond gas.
2. Send ETH as two transactions. A contract-made ETH send pays the new-account charge (last column of the second table). For tokens, Why compares the one-call sends measured on chain with an announce plus a transfer. Umbra's `sendToken` escrows the tokens, so its withdrawal moves them a second time. A single-call design should transfer straight to the stealth address.
3. Keep the announcement compact: the 33-byte key, a 1-byte view tag, and no token or amount the transfer already shows. The saving is the event and calldata gas under Why: small next to the toll and relayer fee.
4. Sponsor spends without a funding transfer that links the address: a relayer or paymaster that takes its fee in the token, as Umbra's does. The funded spend in the first table is the cheapest ERC-5564 route, and it is also the one that links.

```sh
bun run umbra-cost            # newest 60 Umbra sends, 60 withdrawals and up to 60 ERC-5564 announcements per chain; keyless RPC, about 30 min
bun run tables                # regenerates the tables above from data/umbra-cost/
```
