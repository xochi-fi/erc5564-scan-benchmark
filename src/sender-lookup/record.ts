// Compact recorded form: chains.json, registrations.csv and endpoints.csv under data/sender-lookup/.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Registration } from './registry.ts';

export const DATA = 'data/sender-lookup';

export interface ChainRecord { deployBlock: number; confirmedOn: string[]; toBlock: number; crossCheckedThrough: number; agree: string[]; disagree: Record<string, number>; crossCheck?: { source: string; hosts: string[]; requests: number; agree: boolean } }
export interface EnsRecord { registrants: number; named: number; forwardRpcCalls: number; ccipReads: number; resolvesBack: number; registryCorrect: number; textRecordsSet: number; textKeys: string[]; sdkWithName: string }
export interface Recorded { measuredAt: string; refreshedAt?: string; chains: Record<string, ChainRecord>; ens: EnsRecord }
export interface EndpointRow { chain: string; host: string; calls: number; correct: number; empty: number; wrong: number; error: number; medianMs: number | null; cors: boolean }
export type RegistrationRow = Registration & { chain: string };

const REG_COLUMNS = 'chain,block,log_index,registrant,scheme_id,bytes,valid_keys,meta_hash';
const EP_COLUMNS = 'chain,host,calls,correct,empty,wrong,error,median_ms,cors';
const lines = (path: string) => readFileSync(path, 'utf8').trim().split('\n').slice(1).map(line => line.split(','));

export function readRecorded(dir = DATA) {
  const recorded = JSON.parse(readFileSync(join(dir, 'chains.json'), 'utf8')) as Recorded;
  const registrations: RegistrationRow[] = lines(join(dir, 'registrations.csv')).map(([chain, block, logIndex, registrant, schemeId, bytes, valid, metaHash]) => ({
    chain: chain!, id: `${block}:${logIndex}`, registrant: registrant!, schemeId: schemeId!, metaBytes: Number(bytes), metaHash: metaHash!, validKeys: valid === '' ? null : valid === '1',
  }));
  const endpoints: EndpointRow[] = lines(join(dir, 'endpoints.csv')).map(([chain, host, calls, correct, empty, wrong, error, ms, cors]) => ({
    chain: chain!, host: host!, calls: Number(calls), correct: Number(correct), empty: Number(empty), wrong: Number(wrong), error: Number(error), medianMs: ms === '' ? null : Number(ms), cors: cors === '1',
  }));
  return { recorded, registrations, endpoints };
}

export function writeRecorded(dir: string, recorded: Recorded, registrations: RegistrationRow[], endpoints: EndpointRow[] | null) {
  const chains = Object.entries(recorded.chains).map(([key, value]) => ` ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(',\n');
  writeFileSync(join(dir, 'chains.json'), `{\n "measuredAt": ${JSON.stringify(recorded.measuredAt)},${recorded.refreshedAt ? `\n "refreshedAt": ${JSON.stringify(recorded.refreshedAt)},` : ''}\n "chains": {\n${chains}\n },\n "ens": ${JSON.stringify(recorded.ens)}\n}\n`);
  const reg = registrations.map(r => { const [block, logIndex] = r.id.split(':'); return [r.chain, block, logIndex, r.registrant, r.schemeId, r.metaBytes, r.validKeys === null ? '' : r.validKeys ? 1 : 0, r.metaHash].join(','); });
  writeFileSync(join(dir, 'registrations.csv'), `${[REG_COLUMNS, ...reg].join('\n')}\n`);
  if (endpoints) {
    const ep = endpoints.map(e => [e.chain, e.host, e.calls, e.correct, e.empty, e.wrong, e.error, e.medianMs ?? '', e.cors ? 1 : 0].join(','));
    writeFileSync(join(dir, 'endpoints.csv'), `${[EP_COLUMNS, ...ep].join('\n')}\n`);
  }
}
