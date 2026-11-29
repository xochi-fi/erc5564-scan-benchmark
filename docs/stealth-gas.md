# Stealth gas

A stealth address holds tokens but no ETH. How can it pay gas without funding from the recipient's wallet, and what does each way reveal?

Default to an ERC-4337 paymaster paid in the token, on an EIP-7702-delegated stealth address, withdrawing to a fresh address via a relayer or paymaster the payer does not control. Each option adds under two cents over a plain token transfer at one Ethereum fee snapshot; the destination and relayer link spends.

<!-- generated:stealth-gas -->
| Option | Extra gas, fee on Ethereum | Live on Sepolia | Who learns the link (inferred) | Spends seen on chain | Linked, our rules | Linked, 6.1 and 6.2 only |
| --- | ---: | --- | --- | --- | --- | --- |
| Fund from another address (ERC-20) | 21,000, $0.0016 | - | Everyone, from the public funding transfer | ERC-5564 1 of 55 (1 payer); Umbra 1 of 96 | ERC-5564 0; Umbra 1 | ERC-5564 0; Umbra 0 |
| Umbra relayer (tokens paid through Umbra) | 25,145, $0.0019 | 0.0197 USDC, [tx](https://sepolia.etherscan.io/tx/0x4105bd6cef1acb3a87ab2e1e0551ac579921afdf53f883ecc6c4fdcb1fa0ae4a) | Relayer: IP, timing, destination | Umbra 95 of 96 | Umbra 50 | Umbra 50 |
| Permit relayer (ERC-2612; Permit2 needs ETH first) | 147,982, $0.0114 | 0.01 USDC, self-run, [tx](https://sepolia.etherscan.io/tx/0x6687cad921ecdf569d8fa27a029abd4021e98f2566ae904980456e375cd5dd6c) | Relayer: IP, timing, destination | ERC-5564 24 of 55 (5 payers) | ERC-5564 23 | ERC-5564 4 |
| EIP-7702 + Circle paymaster, fee in USDC | 223,557 (201,057 later), $0.0194 | 3.18 USDC via Pimlico [tx](https://sepolia.etherscan.io/tx/0xca410de23cab54fdb5af172e37a402ea31ced9b6933146ed9b29f2cfa26b1ecf); 0.000001 USDC via Candide [tx](https://sepolia.etherscan.io/tx/0x4d91ebde2a495b53a0f89ff7e2516e53bf035124d679ca2e22c9b04345e85962) | Bundler, paymaster; delegate names the wallet | ERC-5564 9 of 55 (4 payers) | ERC-5564 0 | ERC-5564 0 |
| Spend received ETH (ETH only) | 0, $0 | - | An exchange, if sent there | ERC-5564 20 of 55 (14 payers) | ERC-5564 10 | ERC-5564 10 |
| All spends, any route | - | - | - | ERC-5564 55 (23 payers); Umbra 96 | ERC-5564 33; Umbra 51 | ERC-5564 14; Umbra 50 |
<!-- /generated:stealth-gas -->

![Linked and unlinked spends per chain](figures/stealth-linked.svg)
<sub>Linked: destination registered the keys or is the payer (6.1 and 6.2, two of the four heuristics of [Kovács and Seres](https://arxiv.org/abs/2308.01703)), payer-relayed, or tied by a gas funder; whiskers: Wilson 95% on samples; labels give the rate with unresolved spends counted as none or all linked.</sub>

<!-- generated:stealth-gas-facts -->
- Fees: Ethereum on 2026-11-28, median of 1,024 blocks (0.046 gwei, ETH $1,663). The dearest option costs $0.0239 in full and $0.0194 over a plain token transfer; that extra passes two cents above 0.048 gwei, and the window ran 0.034–0.066 gwei, under it in 628 of 1,024 blocks.
- The 55 ERC-5564 spends (to 2026-11-28) come from 23 payers, one with 17; 10 payers have a linked spend under our rules and 8 under 6.1 and 6.2, and 19 spends count as linked only because the payer submitted them. Of 24 relayed spends, 23 are on Base and the payer submitted 22 of those.
<!-- /generated:stealth-gas-facts -->
- Pimlico requires 1.1 gwei against Sepolia's 15 wei; the self-run relayer is our second throwaway key. Scheme 1 is an EOA, so ERC-4337 needs EIP-7702 ([ERC-5564](https://eips.ethereum.org/EIPS/eip-5564)).

```sh
bun run stealth-gas && bun run stealth-gas:usage && bun run stealth-gas:summary && bun run stealth-gas:usage-heads && bun run stealth-gas:verify   # usage: archive RPC, about 40 min; rows stay in work/
bun run stealth-gas:umbra-history && bun run stealth-gas:umbra-eth   # resumable; hours, Routescan quota
bun run stealth-gas:sepolia check   # then 4337, 4337-network-fee, umbra, permit: spends from ~/.config/erc5564-bench keys
```
