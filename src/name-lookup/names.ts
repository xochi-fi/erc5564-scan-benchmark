// Name systems, stealth-record conventions and the pure parts of the census.
import { concat, keccak256, labelhash, namehash, parseAbi, stringToBytes, toEventSelector, toHex, type Hex } from 'viem';
import { normalize } from 'viem/ens';

export const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';
export const ENS_REGISTRY = '0x00000000000c2e074ec69a0dfb2997ba6c7d2e1e';
export const UNIVERSAL_RESOLVER = '0xeeeeeeee14d718c2b47d9923deab1335e144eeee';
/** ENS Public Resolvers: 2023, 2020 and 2019 deployments. */
export const PUBLIC_RESOLVERS = ['0xf29100983e058b709f3d539b0c765937b804ac15', '0x231b0ee14048e9dccd1d247744d114a4eb5e8e63', '0x4976fb03c32e5b8cfe2b6ccb31c09ba78ebaba41'];
export const BASE_REGISTRAR = '0x57f1887a8bf19b14fc0df6fd9b2acc9af147ea85';
/** First block of the ENS registry (2020-01-30). */
export const ENS_FROM_BLOCK = 9_380_380;
export const ETH_NODE = namehash('eth');

export interface NameNft { key: 'wns' | 'gns'; tld: 'wei' | 'gwei'; label: string; address: string; deployBlock: number }
export const NFTS: NameNft[] = [
  { key: 'wns', tld: 'wei', label: '.wei', address: '0x0000000000696760e15f265e828db644a0c242eb', deployBlock: 24_360_416 },
  { key: 'gns', tld: 'gwei', label: '.gwei', address: '0x9d51d507bc7264d4fe8ad1cf7fe191933a0a81d6', deployBlock: 25_403_689 },
];

export const NFT_ABI = parseAbi([
  'event NameRegistered(uint256 indexed tokenId, string label, address indexed owner, uint256 expiresAt)',
  'event NameRenewed(uint256 indexed tokenId, uint256 newExpiresAt)',
  'event SubdomainRegistered(uint256 indexed tokenId, uint256 indexed parentId, string label)',
  'event PrimaryNameSet(address indexed addr, uint256 indexed tokenId)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed id)',
  'function resolve(uint256 tokenId) view returns (address)',
  'function ownerOf(uint256 id) view returns (address)',
  'function expiresAt(uint256 tokenId) view returns (uint256)',
  'function text(uint256 tokenId, string key) view returns (string)',
  'function reverseResolve(address addr) view returns (string)',
  'function computeId(string fullName) pure returns (uint256)',
]);
export const ENS_ABI = parseAbi([
  'function resolver(bytes32 node) view returns (address)',
  'function addr(bytes32 node) view returns (address)',
  'function text(bytes32 node, string key) view returns (string)',
  'function supportsInterface(bytes4 id) view returns (bool)',
  'function nameExpires(uint256 id) view returns (uint256)',
  'function resolve(bytes name, bytes data) view returns (bytes, address)',
  'function reverse(bytes lookupAddress, uint256 coinType) view returns (string, address, address)',
  'event NameRegistered(uint256 indexed id, address indexed owner, uint256 expires)',
]);
export const MULTICALL_ABI = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Result { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Result[] returnData)',
  'function getBlockNumber() view returns (uint256)',
]);

export const TOPIC = {
  nameRegistered: toEventSelector('NameRegistered(uint256,string,address,uint256)'),
  nameRenewed: toEventSelector('NameRenewed(uint256,uint256)'),
  subdomainRegistered: toEventSelector('SubdomainRegistered(uint256,uint256,string)'),
  primaryNameSet: toEventSelector('PrimaryNameSet(address,uint256)'),
  transfer: toEventSelector('Transfer(address,address,uint256)'),
  /** NameNFT and the pre-2020 ENS resolvers. */
  textChanged: toEventSelector('TextChanged(bytes32,string,string)'),
  /** ENS Public Resolver since 2020: the value is in the event. */
  textChangedWithValue: toEventSelector('TextChanged(bytes32,string,string,string)'),
  /** ENSIP-24. */
  dataChanged: toEventSelector('DataChanged(bytes32,string,string,bytes)'),
  ensNameRegistered: toEventSelector('NameRegistered(uint256,address,uint256)'),
};

/** ENSIP-11 coin types the draft ENSIP-30 key can carry: Ethereum, the ENSIP-19 default, and the L2s the registry is on. */
export const COIN_TYPES = [60n, 0x8000_0000n, ...[8453, 42161, 10, 100, 137].map(id => 0x8000_0000n | BigInt(id))];
export type Convention = 'stealth-address-scheme-1' | 'stealth-meta-address[1]' | 'com.opaque.meta' | 'ensip-30';
export const TEXT_KEYS: Convention[] = ['stealth-address-scheme-1', 'stealth-meta-address[1]', 'com.opaque.meta'];
export const DATA_KEYS = COIN_TYPES.map(c => `stealth-meta-address[1][${c}]`);
export const keyTopic = (key: string) => keccak256(toHex(key));
export const conventionOf = (key: string): Convention => (key.startsWith('stealth-meta-address[1][') ? 'ensip-30' : (key as Convention));

/** `st:<chain>:0x<spend><view>`: the 66 key bytes, or null. */
export function parseStealthText(value: string): Hex | null {
  const m = /^st:[a-z]+:0x([0-9a-fA-F]{132})$/.exec(value.trim());
  return m ? (`0x${m[1]!.toLowerCase()}` as Hex) : null;
}
/** ENSIP-30 data value: one flag byte, then the 66 ERC-6538 bytes. */
export const parseEnsip30 = (data: string): Hex | null => (/^0x[0-9a-fA-F]{134}$/.test(data) ? (`0x${data.slice(4).toLowerCase()}` as Hex) : null);
/** Same truncated keccak as registrations.csv. */
export const metaHash = (hex: Hex) => keccak256(hex).slice(0, 18);

export function dnsEncode(name: string): Hex {
  const parts = name.split('.').map(label => {
    const bytes = stringToBytes(label);
    return concat([toHex(bytes.length, { size: 1 }), toHex(bytes)]);
  });
  return concat([...parts, '0x00']);
}
/** ENS .eth token id is the labelhash; its node is namehash(label.eth). */
export const ethNode = (labelId: bigint) => keccak256(concat([ETH_NODE, toHex(labelId, { size: 32 })]));
export { labelhash, namehash };

/** Month of a unix expiry, `YYYY-MM`. */
export const month = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 7);
export function byMonth(expiries: number[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of [...expiries].sort((a, b) => a - b)) out[month(e)] = (out[month(e)] ?? 0) + 1;
  return out;
}

/** ENSIP-15 over registered labels: rejected outright, or normalised to a different string (unreachable by a normalising client). */
export function normalisation(labels: string[]) {
  let rejected = 0, changed = 0;
  for (const label of labels) {
    try { if (normalize(label) !== label) changed++; } catch { rejected++; }
  }
  return { labels: labels.length, rejected, changed };
}

export interface FirstRegistration { label: string; registrant: string }
/** Labels registered top-level on both systems, and how many had different first registrants. */
export function sharedLabels(a: FirstRegistration[], b: FirstRegistration[]) {
  const other = new Map(b.map(r => [r.label, r.registrant]));
  const shared = a.filter(r => other.has(r.label));
  return { shared: shared.map(r => r.label), differentFirst: shared.filter(r => other.get(r.label) !== r.registrant).length };
}
