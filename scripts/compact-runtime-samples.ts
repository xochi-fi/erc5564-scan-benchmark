// Move what every sample of a part repeats (environment, versions, fixtures) into its run.json; samples keep timing only.
// usage: bun scripts/compact-runtime-samples.ts data/scan-cost/runtimes/<host>/<run>...
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const KEEP = ['engine', 'threads', 'viewTag', 'count', 'matchEvery', 'matches', 'repetition', 'verified', 'viewTagHits',
  'scanMs', 'cpuUserMs', 'cpuSystemMs', 'swapPagesDuringSample'];
const SHARED = ['schemaVersion', 'sdkVersion', 'sdkCommit', 'mode', 'seed', 'batchSize', 'warmupCount', 'environment'];

for (const dir of process.argv.slice(2)) for (const part of ['control-before', 'engines', 'control-after']) {
  const file = `${dir}/${part}/samples.jsonl`, runFile = `${dir}/${part}/run.json`;
  const samples = readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  if (samples[0].environment === undefined) continue;
  const run = existsSync(runFile) ? JSON.parse(readFileSync(runFile, 'utf8')) : {};
  for (const key of SHARED) {
    const values = new Set(samples.map(s => JSON.stringify(s[key])));
    if (values.size !== 1) throw new Error(`${file}: ${key} differs between samples`);
    run[key] ??= samples[0][key];
  }
  run.fixtures = Object.fromEntries(samples.map(s => [`${s.count}/${s.matchEvery}`, { sha256: s.fixtureSha256, bytes: s.fixtureBytes }]));
  writeFileSync(runFile, `${JSON.stringify(run, null, 2)}\n`);
  writeFileSync(file, samples.map(s => JSON.stringify(Object.fromEntries(KEEP.filter(k => k in s).map(k => [k, s[k]])))).join('\n') + '\n');
}
