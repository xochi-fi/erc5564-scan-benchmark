# Stealth gas

A fresh stealth address holds tokens but no ETH. How can it pay for gas without funding from the recipient's wallet, and what does each way reveal?

Default to an ERC-4337 paymaster paid in the token, on an EIP-7702-delegated stealth address. Every option costs under two cents; the destination and the relayer are what link spends.

<!-- generated:stealth-gas -->
| Option | Extra gas, fee on Ethereum | Live on Sepolia | Who learns the link (inferred) | Seen on chain |
| --- | ---: | --- | --- | --- |
| Fund from another address (ERC-20) | 21,000, $0.0016 | - | Everyone, from the public funding transfer | ERC-5564 1 of 55, 0 linked; Umbra 1 of 96, 1 linked |
| Umbra relayer (tokens paid through Umbra) | 25,145, $0.0019 | 0.0197 USDC, [tx](https://sepolia.etherscan.io/tx/0x4105bd6cef1acb3a87ab2e1e0551ac579921afdf53f883ecc6c4fdcb1fa0ae4a) | Relayer: IP, timing, destination | Umbra 95 of 96, 50 linked |
| Permit relayer (ERC-2612; Permit2 needs ETH first) | 147,982, $0.01 | 0.01 USDC, self-run, [tx](https://sepolia.etherscan.io/tx/0x6687cad921ecdf569d8fa27a029abd4021e98f2566ae904980456e375cd5dd6c) | Relayer: IP, timing, destination | ERC-5564 24 of 55, 23 linked |
| EIP-7702 + Circle paymaster, fee in USDC | 223,557 (201,057 later), $0.02 | 3.18 USDC via Pimlico [tx](https://sepolia.etherscan.io/tx/0xca410de23cab54fdb5af172e37a402ea31ced9b6933146ed9b29f2cfa26b1ecf); 0.000001 USDC via Candide [tx](https://sepolia.etherscan.io/tx/0x4d91ebde2a495b53a0f89ff7e2516e53bf035124d679ca2e22c9b04345e85962) | Bundler, paymaster; delegate names the wallet | ERC-5564 9 of 55, 0 linked |
| Spend received ETH (ETH only) | 0, $0 | - | An exchange, if sent there | ERC-5564 20 of 55, 10 linked |
<!-- /generated:stealth-gas -->

![Linked and unlinked spends per chain](figures/stealth-linked.svg)
<sub>Linked: the destination registered the keys ([Kovács and Seres](https://arxiv.org/abs/2308.01703) 6.1) or, for ERC-5564, the payer relayed the spend; whiskers: Wilson 95% on sampled chains.</sub>

- Recommendation: withdraw to a fresh address, never the key registrant or an address tied to the user, through a relayer or paymaster the payer does not control.
- On Base the payer itself relayed 22 of the 24 ERC-5564 spends sent by another address.
- Pimlico requires 1.1 gwei against Sepolia's 15 wei; the self-run relayer is a second throwaway key. Scheme 1 derives an EOA, so ERC-4337 needs EIP-7702 ([ERC-5564](https://eips.ethereum.org/EIPS/eip-5564)).

```sh
bun run stealth-gas && bun run stealth-gas:usage && bun run stealth-gas:verify   # usage: archive RPC, about 40 min
bun run stealth-gas:umbra-history && bun run stealth-gas:umbra-eth   # resumable; about 1.5 h
bun run stealth-gas:sepolia check   # then 4337, 4337-network-fee, umbra, permit: spends from ~/.config/erc5564-bench keys
```
