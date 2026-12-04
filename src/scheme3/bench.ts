// Scan cost of schemeId 3 beside schemeId 1 on the same ECDH backend. One fresh process per sample, under Bun or Node.
// usage: bun run src/scheme3/bench.ts --runtime PATH --engines js,wasm,native --count 10000 --repetitions 3 --output DIR
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { keccak_256 } from '@noble/hashes/sha3';
import { backend, bytes, DRAFT, ENGINES, scan, type Engine } from './scheme3.ts';
import { keySeed, prepare, recipient, rowAt, SEED } from './fixture.ts';

const root = resolve(import.meta.dirname, '../..');
const runtimeName = () => typeof Bun !== 'undefined' ? `bun ${Bun.version}` : `node ${process.versions.node} (V8 ${process.versions.v8})`;

/** schemeId 1 on the pinned scan-cost fixture: ECDH, keccak256, view tag, then the address on a hit. */
async function scheme1(engine: Engine, dir: string) {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const text = readFileSync(join(dir, 'announcements.jsonl'), 'utf8');
  if (createHash('sha256').update(text).digest('hex') !== manifest.fixtureSha256) throw new Error(`${dir}: digest differs from its manifest`);
  const rows = text.trim().split('\n').map(line => {
    const log = JSON.parse(line), d = log.data.slice(2);
    return { epk: bytes(d.slice(192, 258)), tag: Number.parseInt(d.slice(384, 386), 16), address: bytes(log.topics[2].slice(26)) };
  });
  const viewing = bytes(manifest.recipient.viewingPrivateKey), spending = bytes(manifest.recipient.spendingPublicKey);
  const b = await backend(engine, recipient());
  const run = () => {
    const hits: number[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      const shared = b.ecdh(r.epk, viewing);
      if (shared === null) throw new Error('invalid ephemeral key');
      const h = keccak_256(shared);
      if (h[0] !== r.tag) continue;
      const a = keccak_256(b.addScalar(spending, h).subarray(1)).subarray(12);
      if (a.every((x, j) => x === r.address[j])) hits.push(i);
    }
    return hits;
  };
  return { run, expected: manifest.expectedIndices as number[], sha256: manifest.fixtureSha256 as string };
}
async function sample(o: { scheme: number; engine: Engine; fixture: string; work: string; count: number; fixtureCase: 'zero' | 'sparse'; repetition: number }) {
  let job: { run: () => number[]; expected: number[]; sha256: string };
  if (o.scheme === 1) job = await scheme1(o.engine, o.fixture);
  else {
    const f = await prepare(o.work, o.count, o.fixtureCase);
    const keys = recipient(), b = await backend(o.engine, keys), n = f.rows.length / 1142;
    job = { run: () => { const hits: number[] = []; for (let i = 0; i < n; i++) if (scan(b, keys, rowAt(f.rows, i))) hits.push(i); return hits; }, expected: f.expected, sha256: f.sha256 };
  }
  if (typeof Bun !== 'undefined') Bun.gc(true); else globalThis.gc?.();
  const t = performance.now();
  const hits = job.run();
  const scanMs = performance.now() - t;
  const verified = hits.length === job.expected.length && hits.every((h, i) => h === job.expected[i]);
  if (!verified) throw new Error(`oracle miss: ${hits.length} matches, expected ${job.expected.length}`);
  return { draft: DRAFT, scheme: o.scheme, engine: o.engine, runtime: runtimeName(), cpu: cpus()[0]?.model, count: o.count, case: o.fixtureCase,
    fixtureSha256: job.sha256, repetition: o.repetition, scanMs, msPerAnnouncement: scanMs / o.count, matches: hits.length, verified };
}

const { values } = parseArgs({ options: {
  worker: { type: 'string' }, runtime: { type: 'string', default: process.execPath }, engines: { type: 'string', default: 'js,wasm' },
  schemes: { type: 'string', default: '1,3' }, count: { type: 'string', default: '10000' }, cases: { type: 'string', default: 'zero,sparse' },
  repetitions: { type: 'string', default: '3' }, rust: { type: 'string' }, fixtures: { type: 'string', default: join(root, 'work/fixtures') }, output: { type: 'string' },
} });
if (values.worker) {
  process.stdout.write(`${JSON.stringify(await sample(JSON.parse(values.worker)))}\n`);
} else {
  const output: string = values.output ?? '';
  if (!output) throw new Error('--output is required');
  mkdirSync(output, { recursive: false });
  const startedAt = new Date().toISOString();
  const node = /(^|\/)node[^/]*$/.test(values.runtime);
  const work = join(values.fixtures, 'scheme3');
  for (const scheme of values.schemes.split(',').map(Number)) for (const fixtureCase of values.cases.split(',') as ('zero' | 'sparse')[])
    for (const engine of values.engines.split(',') as Engine[]) {
      if (engine === ('rust' as Engine)) { if (scheme === 3) await rust(fixtureCase); continue; }
      if (!ENGINES.includes(engine)) throw new Error(`unknown engine ${engine}`);
      for (let repetition = 1; repetition <= Number(values.repetitions); repetition++) {
        const job = { scheme, engine, fixture: join(values.fixtures, `${values.count}-${fixtureCase}`), work, count: Number(values.count), fixtureCase, repetition };
        const args = [...(node ? ['--expose-gc', '--disable-warning=ExperimentalWarning'] : []), import.meta.filename, '--worker', JSON.stringify(job)];
        const child = spawnSync(values.runtime, args, { encoding: 'utf8', maxBuffer: 1 << 24 });
        if (child.status !== 0) throw new Error(`scheme ${scheme} ${engine} failed:\n${child.stderr}`);
        const result = JSON.parse(child.stdout);
        console.error(`scheme ${scheme} ${fixtureCase} ${engine} ${result.runtime} #${repetition}: ${result.msPerAnnouncement.toFixed(4)} ms`);
        appendFileSync(join(output, 'samples.jsonl'), `${JSON.stringify(result)}\n`);
      }
    }
  async function rust(fixtureCase: 'zero' | 'sparse') {
    if (!values.rust) throw new Error('--rust PATH to the scan_bench binary');
    const f = await prepare(work, Number(values.count), fixtureCase);
    for (let repetition = 1; repetition <= Number(values.repetitions); repetition++) {
      const child = spawnSync(values.rust, [join(work, f.name, 'rows.bin'), Buffer.from(keySeed(SEED, 'recipient')).toString('hex')], { encoding: 'utf8' });
      if (child.status !== 0) throw new Error(`rust failed:\n${child.stderr}`);
      const r = JSON.parse(child.stdout);
      if (JSON.stringify(r.matches) !== JSON.stringify(f.expected)) throw new Error('rust: oracle miss');
      const result = { draft: DRAFT, scheme: 3, engine: 'rust', runtime: 'rust reference 9e05321 (k256, ml-kem 0.3)', cpu: cpus()[0]?.model, count: r.count, case: fixtureCase,
        fixtureSha256: f.sha256, repetition, scanMs: r.scanMs, msPerAnnouncement: r.scanMs / r.count, matches: r.matches.length, verified: true };
      console.error(`scheme 3 ${fixtureCase} rust #${repetition}: ${result.msPerAnnouncement.toFixed(4)} ms`);
      appendFileSync(join(output, 'samples.jsonl'), `${JSON.stringify(result)}\n`);
    }
  }
  writeFileSync(join(output, 'run.json'), `${JSON.stringify({ draft: DRAFT, startedAt, finishedAt: new Date().toISOString(), options: values }, null, 2)}\n`);
}
