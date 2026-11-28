import { ProjectivePoint } from '@noble/secp256k1';
import { decodeFunctionResult, encodeFunctionData, keccak256, parseAbi, toEventSelector } from 'viem';
import type { LogFilter, RpcLog } from '../chain-volume/rpc.ts';

// ERC-6538 singleton, CREATE2 at the same address on every chain (eips.ethereum.org/EIPS/eip-6538).
export const REGISTRY = '0x6538e6bf4b0ebd30a8ea093027ac2422ce5d6538';
export const REGISTRY_ABI = parseAbi([
  'event StealthMetaAddressSet(address indexed registrant, uint256 indexed schemeId, bytes stealthMetaAddress)',
  'function stealthMetaAddressOf(address registrant, uint256 schemeId) view returns (bytes)',
]);
export const SET_TOPIC = toEventSelector('StealthMetaAddressSet(address,uint256,bytes)');
export const REGISTRY_FILTER: LogFilter = { address: REGISTRY, topic0: SET_TOPIC };
/** Never registered on any measured chain (checked against the recorded logs). */
export const UNREGISTERED = '0x000000000000000000000000000000000000dead';

/** schemeId is a decimal string (uint256); validKeys is null outside scheme 1. */
export interface Registration { id: string; registrant: string; schemeId: string; metaBytes: number; metaHash: string; validKeys: boolean | null }

const word = (topic: string) => `0x${topic.slice(26)}`.toLowerCase();

/** Compressed spending key then viewing key, 33 bytes each, both on secp256k1 (ERC-5564 scheme 1). */
export function validMetaAddress(hex: string): boolean {
  if (hex.length !== 2 + 132) return false;
  try {
    ProjectivePoint.fromHex(hex.slice(2, 68));
    ProjectivePoint.fromHex(hex.slice(68));
    return true;
  } catch {
    return false;
  }
}

const metaHash = (hex: string) => keccak256(hex as `0x${string}`).slice(0, 18);

export function decodeRegistration(log: RpcLog): Registration {
  // ABI-encoded bytes: offset word, length word, data.
  const length = Number(BigInt(`0x${log.data.slice(66, 130)}`));
  const meta = `0x${log.data.slice(130, 130 + length * 2)}`.toLowerCase();
  return {
    id: `${log.blockNumber}:${log.logIndex}`,
    registrant: word(log.topics[1]!),
    schemeId: BigInt(log.topics[2]!).toString(),
    metaBytes: length,
    metaHash: metaHash(meta),
    validKeys: BigInt(log.topics[2]!) === 1n ? validMetaAddress(meta) : null,
  };
}

/** Latest registration per (registrant, schemeId): what stealthMetaAddressOf should return. */
export function latestEntries<T extends Registration>(registrations: T[]): Map<string, T> {
  const latest = new Map<string, T>();
  for (const entry of registrations) latest.set(`${entry.registrant}:${entry.schemeId}`, entry);
  return latest;
}

export function summarize(registrations: Registration[]) {
  const latest = latestEntries(registrations);
  const schemes: Record<string, number> = {};
  for (const entry of registrations) schemes[entry.schemeId] = (schemes[entry.schemeId] ?? 0) + 1;
  return {
    registrations: registrations.length,
    registrants: new Set(registrations.map(entry => entry.registrant)).size,
    entries: latest.size,
    reRegistered: registrations.length - latest.size,
    changedKeys: [...latest.values()].filter(last => registrations.some(entry => entry.registrant === last.registrant && entry.schemeId === last.schemeId && entry.metaHash !== last.metaHash)).length,
    schemes,
    invalidLatest: [...latest.values()].filter(entry => entry.validKeys === false).length,
  };
}

export const lookupData = (registrant: string, schemeId: string) =>
  encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'stealthMetaAddressOf', args: [registrant as `0x${string}`, BigInt(schemeId)] });

export type LookupVerdict = 'correct' | 'empty' | 'wrong' | 'error';

/** Compares one eth_call answer with the latest logged entry (expectedHash null: never registered). */
export function lookupVerdict(result: string | null, expectedHash: string | null): LookupVerdict {
  if (result === null) return 'error';
  let bytes: string;
  try {
    bytes = decodeFunctionResult({ abi: REGISTRY_ABI, functionName: 'stealthMetaAddressOf', data: result as `0x${string}` }).toLowerCase();
  } catch {
    return result === '0x' && expectedHash !== null ? 'empty' : 'wrong';
  }
  if (bytes === '0x') return expectedHash === null ? 'correct' : 'empty';
  return metaHash(bytes) === expectedHash ? 'correct' : 'wrong';
}
