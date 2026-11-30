// Compact recorded form under data/name-lookup/: census.json, lookup.csv, lookup.json. Aggregates only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DATA = 'data/name-lookup';
export const CENSUS = join(DATA, 'census.json');
export const LOOKUP_CSV = join(DATA, 'lookup.csv');
export const LOOKUP_JSON = join(DATA, 'lookup.json');

export interface SystemCensus {
  names: number | null; subdomains: number | null; renewed: number | null; primaryNames: number | null;
  /** ERC-6538 registrants (any chain, live entry) with a primary name here, of all of them. */
  registrantsNamed: [number, number];
  expired: number | null; expiry: Record<string, number>;
  normalisation: { labels: number; rejected: number; changed: number } | null;
}
/** reachable: the name's current resolver holds the record; vsRegistry: its value against stealthMetaAddressOf(resolved, 1) on mainnet. */
export interface RecordRow { system: string; convention: string; reachable: boolean; vsRegistry: 'equal' | 'differs' | 'no registry entry' | 'cleared or malformed'; count: number }
/** Counts since the baseline block `since`: the first census. */
export interface Snapshot { date: string; toBlock: number; since: number; records: number; systems: Record<string, { names: number; ownerChanged: number; renewed: number; expired: number; handedOverWithKeys: number }> }
export interface Census {
  measuredAt: string; toBlock: number; timestamp: number; requests: number; registrants: { mainnet: number; sepoliaOnly: number }; hosts: { a: string[]; b: string[] }; disagree: string[]; unchecked?: string[];
  systems: Record<string, SystemCensus>;
  records: RecordRow[];
  collisions: { shared: number; differentFirst: number; threeWay: number; threeDiffer: number; anyDiffer: number };
  failures: {
    /** Derived: names resolving to a mainnet registrant whose last hand-over came after that entry. Does not show whose keys they are. */
    handOverAfterEntry: Record<string, [number, number]>;
    ensLapsed: { windows: Array<{ fromBlock: number; registrations: number }>; grace: [number, number]; past: [number, number] };
    offchain: Array<{ name: string; resolver: string; wildcard: boolean }>;
  };
  history: Snapshot[];
}

/** sdk, sdk-e541fca: replays of the SDK's call sequence; batched-5: the SDK's five chains at once; the rest: Ethereum registry only, probed endpoints. */
export const MODES = ['sdk', 'sdk-e541fca', 'batched-5', 'sequential', 'batched', 'parallel'] as const;
export type Mode = (typeof MODES)[number];
/** set: example (the three public names) or positive (names found at run time with a record or entry; system is then where the entry lives). */
export interface LookupRow { host: string; set: string; system: string; mode: Mode; samples: number; correct: number; empty: number; wrong: number; stale: number; error: number; requests: number; roundTrips: number; medianMs: number | null; p90Ms: number | null }
export interface LookupMeta {
  measuredAt: string; vantage: string; samples: number; sdkSamples: number; positiveSamples: number; deadlineMs: number; pacing: string;
  targets: Array<{ system: string; name: string; textKey: string; text: boolean; registry: boolean }>;
  positives: number;
  /** How the found names were chosen: block, candidates by system and reason, whether the cap bound, a digest of the sorted names. */
  selection: Selection & { digest: string; withEthereumExpectation: number };
  sdk: {
    repo: string; file: string;
    /** SDK main when the run started: head, the blobs of the mirrored files, and the size of the compromised-key list read from it. */
    pin: { head: string; readAt: string; blobs: Record<string, string>; compromisedKeys: number };
    replays: Array<{ mode: string; commit: string; date: string; label: string }>;
    /** Found names whose avatar record the replay read; the avatar host is not contacted. */
    avatarHosts: number;
  };
}
export interface Selection { block: number; candidates: Record<string, { record: number; entry: number }>; total: number; capped: boolean }

const COLUMNS = 'host,set,system,mode,samples,correct,empty,wrong,stale,error,requests,round_trips,median_ms,p90_ms';
export const lookupCsv = (rows: LookupRow[]) => `${[COLUMNS, ...rows.map(r => [r.host, r.set, r.system, r.mode, r.samples, r.correct, r.empty, r.wrong, r.stale, r.error, r.requests, r.roundTrips, r.medianMs ?? '', r.p90Ms ?? ''].join(','))].join('\n')}\n`;

export function readNameLookup(dir = DATA) {
  const census = JSON.parse(readFileSync(join(dir, 'census.json'), 'utf8')) as Census;
  const meta = JSON.parse(readFileSync(join(dir, 'lookup.json'), 'utf8')) as LookupMeta;
  const num = (v: string | undefined) => (v === '' || v === undefined ? null : Number(v));
  const lookup: LookupRow[] = readFileSync(join(dir, 'lookup.csv'), 'utf8').trim().split('\n').slice(1).map(line => {
    const [host, set, system, mode, ...n] = line.split(',');
    const [samples, correct, empty, wrong, stale, error, requests, roundTrips] = n.slice(0, 8).map(Number) as number[];
    return { host: host!, set: set!, system: system!, mode: mode as Mode, samples: samples!, correct: correct!, empty: empty!, wrong: wrong!, stale: stale!, error: error!, requests: requests!, roundTrips: roundTrips!, medianMs: num(n[8]), p90Ms: num(n[9]) };
  });
  return { census, meta, lookup };
}
