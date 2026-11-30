// Bundles the page's scan code and pinned fixture into one script for the hermes CLI (no modules, no performance, no WebAssembly).
// usage: bun run src/device-bench/hermes.ts DIR [crypto|sdk] [COUNT]; then: hermes DIR/scan.js
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { BENCH_PACKED_SHA256, packedFixture } from './build.ts';

const [dir = 'results/hermes', engine = 'crypto', count = '1000'] = Bun.argv.slice(2);
const out = resolve(dir);
await mkdir(out, { recursive: true });
const fixture = await packedFixture(join(out, 'fx'));
if (fixture.packedSha256 !== BENCH_PACKED_SHA256) throw new Error('fixture differs from the pinned page fixture');
await writeFile(join(out, 'fixture.json'), JSON.stringify(fixture));
await writeFile(join(out, 'entry.ts'), `
globalThis.performance ??= { now: () => Date.now() } as Performance;
import { runScan } from ${JSON.stringify(resolve(import.meta.dir, 'scan.ts'))};
import fixture from './fixture.json';
runScan(fixture as never, ${JSON.stringify(engine)}, ${Number(count)}, 250).then(r => {
  print(JSON.stringify({ engine: ${JSON.stringify(engine)}, count: ${Number(count)}, chunk: 250, packedSha256: fixture.packedSha256, scanMs: r.scanMs,
    msPerAnnouncement: r.scanMs / ${Number(count)}, matches: r.matches.length, expectedMatches: r.expected.length, verified: r.verified,
    bigint: typeof BigInt, webAssembly: typeof WebAssembly }));
}, e => print('error ' + e));
declare function print(s: string): void;
`);
const built = await Bun.build({ entrypoints: [join(out, 'entry.ts')], target: 'browser', format: 'iife', outdir: out, naming: 'scan.js' });
if (!built.success) throw new AggregateError(built.logs, 'bundle failed');
console.log(join(out, 'scan.js'));
