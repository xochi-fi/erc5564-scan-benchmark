// `git fetch origin feed && bun run freshness:publish-lag [SINCE_ISO]`: how far the published feed trails head. Reads
// the manifests of each `feed` branch commit since SINCE (default two days back), the block time of every published finalized block, each chain's head, and the
// manifests raw.githubusercontent.com and jsDelivr serve now. Read-only and keyless, one request per 500 ms per host.
// Writes data/freshness/publish-lag.json, keeping earlier `now` snapshots.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { PoliteHttp, USER_AGENT } from '../chain-volume/http.ts';
import { FEED_CHAINS } from '../feed/format.ts';
import { FRESHNESS_CHAINS } from './run.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const REPO = 'xochi-fi/erc5564-scan-benchmark';
/** The feed workflow's schedule, as committed. */
const CRON = /cron:\s*'([^']+)'/.exec(readFileSync(`${ROOT}.github/workflows/feed.yml`, 'utf8'))![1]!;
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
  const since = new Date(Bun.argv[2] ?? Date.now() - 2 * 86_400_000).toISOString();
  const commits = git('log', 'origin/feed', `--since=${since}`, '--format=%H %cI').split('\n').map(l => { const [sha, at] = l.split(' '); return { sha: sha!, at: at! }; }).reverse();
  const chains: Record<string, unknown> = {}, snapshot: Record<string, unknown> = {};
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
    chains[key] = { rpc: new URL(url).host, published };
    snapshot[key] = { head, ...now };
  }
  const file = `${ROOT}data/freshness/publish-lag.json`;
  const earlier = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')).snapshots ?? []) : [];
  const result = { since, cron: CRON, commits, chains, snapshots: [...earlier, { measuredAt: new Date().toISOString(), chains: snapshot }] };
  writeFileSync(file, `${JSON.stringify(result)}\n`);
  console.log(JSON.stringify(result, null, 1));
}
