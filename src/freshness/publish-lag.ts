// `git fetch origin feed && bun run freshness:publish-lag`: how far the published feed trails head. Reads each
// `feed` branch commit's manifests, the block time of every published finalized block, each chain's head, and the
// manifests raw.githubusercontent.com and jsDelivr serve now. Read-only and keyless, one request per 500 ms per host.
// Writes data/freshness/publish-lag.json.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PoliteHttp, USER_AGENT } from '../chain-volume/http.ts';
import { FEED_CHAINS } from '../feed/format.ts';
import { FRESHNESS_CHAINS } from './run.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const REPO = 'xochi-fi/erc5564-scan-benchmark';
const CRON = '17 */6 * * *';
const CDN = { raw: `https://raw.githubusercontent.com/${REPO}/feed`, jsdelivr: `https://cdn.jsdelivr.net/gh/${REPO}@feed` };
const http = new PoliteHttp({ minIntervalMs: 500 });
const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
const finalizedOf = (text: string) => JSON.parse(text).finalized.number as number;

async function block(url: string, tag: number | 'latest') {
  const res = await http.request(url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: [tag === 'latest' ? tag : `0x${tag.toString(16)}`, false] }) });
  const b = JSON.parse(res.text).result;
  return { number: Number(BigInt(b.number)), time: Number(BigInt(b.timestamp)) };
}

if (import.meta.main) {
  const commits = git('log', 'origin/feed', '--format=%H %cI').split('\n').map(l => { const [sha, at] = l.split(' '); return { sha: sha!, at: at! }; }).reverse();
  const chains: Record<string, unknown> = {};
  for (const { key, chainId } of FEED_CHAINS) {
    const { url } = FRESHNESS_CHAINS[key]!;
    const times = new Map<number, number>();
    const time = async (n: number) => times.get(n) ?? times.set(n, (await block(url, n)).time).get(n)!;
    const published = [];
    for (const c of commits) {
      const f = ['a', 'b'].map(feed => { try { return finalizedOf(git('show', `${c.sha}:${feed}/v1/${chainId}/manifest.json`)); } catch { return null; } });
      const low = Math.min(...f.filter((n): n is number => n !== null));
      published.push({ at: c.at, finalized: f, finalizedTime: await time(low) });
    }
    // What a client can advance to: the lower finalized block of feeds A and B.
    const served: Record<string, { finalized: number; cacheControl: string | null }> = {};
    for (const [name, base] of Object.entries(CDN)) {
      const got = [];
      for (const feed of ['a', 'b']) {
        const res = await fetch(`${base}/${feed}/v1/${chainId}/manifest.json`, { headers: { 'user-agent': USER_AGENT } });
        got.push({ finalized: finalizedOf(await res.text()), cacheControl: res.headers.get('cache-control') });
        await Bun.sleep(500);
      }
      served[name] = { finalized: Math.min(...got.map(g => g.finalized)), cacheControl: got[0]!.cacheControl };
    }
    const head = await block(url, 'latest');
    const now = Object.fromEntries(await Promise.all(Object.entries(served).map(async ([name, s]) =>
      [name, { ...s, blocksBehind: head.number - s.finalized, secondsBehind: head.time - await time(s.finalized) }])));
    chains[key] = { rpc: new URL(url).host, head, published, now };
  }
  const result = { measuredAt: new Date().toISOString(), cron: CRON, commits, chains };
  writeFileSync(`${ROOT}data/freshness/publish-lag.json`, `${JSON.stringify(result)}\n`);
  console.log(JSON.stringify(result, null, 1));
}
