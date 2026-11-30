import { generateFixture } from '../shared/fixtures.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { origin, replay, scope } from './config.ts';
import type { Input, RawLog } from './browser.ts';

const output = Bun.argv[2];
if (!output) throw new Error('Pass a local sample directory');
await mkdir(output, { recursive: true });
const dir = `${output}/fixture-source`;
const build = await Bun.build({ entrypoints: ['src/browser-discovery/browser.ts'], target: 'browser' });
const [artifact] = build.outputs;
if (!build.success || !artifact) throw new Error(build.logs.join('\n'));
const bundle = await artifact.text();
const fixtureBlocks = [scope.saved + 750, scope.start + 50, scope.saved + 1750, scope.saved + 100];
// kept: recorded evidence depends on it
const manifest = await generateFixture(dir, { seed: 'phase4:base:browser:v1', count: 4, matchEvery: 2 });
const raw = (await Bun.file(`${dir}/announcements.jsonl`).text()).trim().split('\n')
  .map(line => JSON.parse(line) as RawLog);
if (raw.length !== fixtureBlocks.length) throw new Error('Unexpected fixture row count');
const rows = fixtureBlocks.map((block, i) => ({
  block, raw: { ...raw[i]!, blockNumber: `0x${block.toString(16)}` },
  expected: manifest.expectedIndices.includes(i),
}));
const fixture: Input['fixture'] = { recipient: manifest.recipient, rows };
const html = '<!doctype html><meta charset="utf-8"><title>Base browser discovery</title><script type="module" src="/browser.js"></script><p>Base browser discovery</p>';

const controlEvents: { method: string; path: string; origin: string | null; status: number }[] = [];
Bun.serve({
  hostname: '127.0.0.1', port: 8765,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const allowed = path === '/allow' && request.headers.get('origin') === origin;
    const headers = allowed ? {
      'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST',
      'access-control-allow-headers': 'content-type',
    } : {};
    const status = request.method === 'OPTIONS' ? 204 : 200;
    controlEvents.push({ method: request.method, path, origin: request.headers.get('origin'), status });
    if (status === 204) return new Response(null, { status, headers });
    const { id } = await request.json() as { id: number };
    return Response.json({ jsonrpc: '2.0', id, result: scope.chainId }, { headers });
  },
});
Bun.serve({
  hostname: '127.0.0.1', port: Number(new URL(origin).port),
  async fetch(request) {
    const pathname = new URL(request.url).pathname;
    const sampleName = /^\/samples\/([a-z0-9-]+\.json)$/.exec(pathname)?.[1];
    if (sampleName && request.method === 'POST') {
      await writeFile(`${output}/${sampleName}`, await request.text(), { flag: 'wx' });
      return new Response(null, { status: 204 });
    }
    switch (pathname) {
      case '/': return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
      case '/browser.js': return new Response(bundle, { headers: { 'content-type': 'text/javascript' } });
      case '/fixture': return Response.json(fixture);
      case '/control-events': return Response.json(controlEvents);
      default: return new Response(null, { status: 404 });
    }
  },
});
// Replay of the first reference capture: chain id, the pinned head and every log it returned, filtered by range.
const capture = (await Bun.file('data/browser-discovery/reference.json').json()).captures[0] as { requests: { request: { method: string }; body: string }[] };
const answer = (method: string) => capture.requests.filter(q => q.request.method === method).map(q => JSON.parse(q.body).result);
const [chainId] = answer('eth_chainId'), [headBlock] = answer('eth_getBlockByNumber');
const logs = answer('eth_getLogs').flat() as RawLog[];
const cors = { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' };
Bun.serve({
  hostname: '127.0.0.1', port: Number(new URL(replay).port),
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const { id, method, params } = await request.json() as { id: number; method: string; params: any[] };
    const range = (p: { fromBlock: string; toBlock: string }) => logs.filter(l => Number(l.blockNumber) >= Number(p.fromBlock) && Number(l.blockNumber) <= Number(p.toBlock));
    const result = method === 'eth_chainId' ? chainId : method === 'eth_getBlockByNumber' ? headBlock : method === 'eth_getLogs' ? range(params[0]) : null;
    return Response.json({ jsonrpc: '2.0', id, result }, { headers: cors });
  },
});
console.log(origin, replay);
