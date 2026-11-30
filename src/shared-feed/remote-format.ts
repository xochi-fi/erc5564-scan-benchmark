// samples.jsonl: a run header, then one sample per line with requests as
// [source, operation, status, decodedBytes, wireBytes, cache, edge, fetchMs, encoding?, detail?]: cache is the CDN's x-cache
// or cf-cache-status, edge its x-served-by or cf-ray, encoding the response's content-encoding, detail what else was recorded
// (time to headers, resolved addresses, CDN timing and age).
export type Request = {
  source: string; operation: string; status: number; responseBytes: number; wireBytes: number | null;
  cache: string | null; servedBy: string | null; fetchMs: number; encoding?: string | null; detail?: Record<string, unknown>;
};
type Tuple = [string, string, number, number, number | null, string | null, string | null, number, (string | null)?, Record<string, unknown>?];
export type Sample = Record<string, unknown> & { label: string; requests: Request[] };

const round = (ms: number) => Math.round(ms * 10) / 10;
const toTuple = (r: Request): Tuple => r.detail !== undefined
  ? [r.source, r.operation, r.status, r.responseBytes, r.wireBytes, r.cache, r.servedBy, round(r.fetchMs), r.encoding ?? null, r.detail]
  : r.encoding === undefined
    ? [r.source, r.operation, r.status, r.responseBytes, r.wireBytes, r.cache, r.servedBy, round(r.fetchMs)]
    : [r.source, r.operation, r.status, r.responseBytes, r.wireBytes, r.cache, r.servedBy, round(r.fetchMs), r.encoding];
const fromTuple = ([source, operation, status, responseBytes, wireBytes, cache, servedBy, fetchMs, encoding, detail]: Tuple): Request =>
  ({ source, operation, status, responseBytes, wireBytes, cache, servedBy, fetchMs, ...(encoding === undefined ? {} : { encoding }), ...(detail === undefined ? {} : { detail }) });

export function writeSamples(header: Record<string, unknown>, samples: Record<string, Record<string, unknown> & { requests: Request[] }>) {
  return [JSON.stringify(header), ...Object.entries(samples).map(([label, sample]) =>
    JSON.stringify({ label, ...sample, requests: sample.requests.map(toTuple) }))].join('\n') + '\n';
}

export function readSamples(text: string) {
  const [first, ...lines] = text.trim().split('\n');
  const header = JSON.parse(first!) as Record<string, unknown>;
  const samples: Record<string, Sample> = {};
  for (const line of lines) {
    const sample = JSON.parse(line) as Sample & { requests: Tuple[] };
    samples[sample.label] = { ...sample, requests: (sample.requests as unknown as Tuple[]).map(fromTuple) };
  }
  return { header, samples };
}
