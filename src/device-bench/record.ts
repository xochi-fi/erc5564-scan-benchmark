// `bun run device-bench:record FILE [--issue] [--author LOGIN]`: validates a device bench submission (a JSON file,
// or with --issue the body of a "Device bench result" issue) and writes it to data/device-bench/. Exits 1 with
// the reasons when it is rejected. Checks what can be checked: schema, pinned fixture digests, the oracle of
// every run, and plausible ranges. A fabricated timing that passes these checks cannot be detected.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { DEVICE_CLASSES } from './detect.ts';
import { isGeneric } from './recorded.ts';
import { PAGE_VERSION, BENCH_COUNT, BENCH_MATCH_EVERY, BENCH_PACKED_SHA256, BENCH_SEED } from './build.ts';

export const BENCH_FIXTURE_SHA256 = '63ea0c665c7c8a98fe1643ccddc979c2407fc7748aad87e3addd091c8ff50444';
const text = (max: number) => z.string().max(max);
type Issue = (message: string) => void;

const device = {
  startedAt: z.string().datetime(),
  device: text(80).min(1), deviceClass: z.enum(DEVICE_CLASSES).optional(), os: text(60), browser: text(60), jit: z.enum(['on', 'off-lockdown', 'off-other', 'unknown']), notes: text(200).nullable(),
  detected: z.object({
    os: text(40), osVersion: text(40).nullable(), browser: text(40), browserVersion: text(40).nullable(), device: text(80), app: text(60).nullable(),
    deviceClass: z.enum(DEVICE_CLASSES).optional(), arch: text(20).nullable().optional(),
    hints: z.object({ renderer: text(200).nullable(), threads: z.number().int().positive().max(1024).nullable(), memoryGiB: z.number().positive().max(1024).nullable(), arch: text(20).nullable(),
      bitness: text(4).nullable(), model: text(80).nullable(), platformVersion: text(40).nullable(), screen: text(40) }).strict().optional(), suggestion: text(200).nullable().optional(),
    deviceCandidates: z.array(text(120)).max(10), jitGuess: z.enum(['on', 'off-lockdown', 'unknown']), jitReason: text(120),
    uaChModel: text(80).nullable(), uaChPlatform: text(40).nullable(), uaChPlatformVersion: text(40).nullable(),
  }).strict(),
  userAgent: text(400), screen: z.object({ width: z.number().int().positive().max(10000), height: z.number().int().positive().max(10000), devicePixelRatio: z.number().positive().max(10) }).strict(),
  hardwareConcurrency: z.number().int().positive().max(512).nullable(), webAssembly: z.boolean(), secureContext: z.boolean(),
  seed: z.literal(BENCH_SEED), fixtureSha256: z.literal(BENCH_FIXTURE_SHA256), packedSha256: z.literal(BENCH_PACKED_SHA256),
};
// Floor 0.01 ms: a third of native libsecp256k1 on one i7-13700K thread (docs/scan-cost.md); the page scans on one thread.
const run = {
  engine: z.enum(['crypto', 'sdk', 'wasm']), chunk: z.union([z.literal(250), z.literal(10)]), worker: z.boolean(),
  scanMs: z.number().positive(), msPerAnnouncement: z.number().min(0.01).max(2000),
  matches: z.number().int(), expectedMatches: z.number().int(), verified: z.literal(true),
};
type Run = { engine: string; count: number; scanMs: number; msPerAnnouncement: number; matches: number; expectedMatches: number };

function checkRun(r: Run, issue: Issue) {
  const expected = Math.floor((r.count - 1) / BENCH_MATCH_EVERY) + 1;
  if (r.matches !== expected || r.expectedMatches !== expected) issue(`matches must equal the fixture schedule (${expected})`);
  if (Math.abs(r.scanMs / r.count - r.msPerAnnouncement) > 0.001 + r.msPerAnnouncement * 0.001) issue('msPerAnnouncement does not equal scanMs / count');
}
function checkDevice(r: { startedAt: string; jit: string; webAssembly: boolean }, issue: Issue) {
  if (Date.parse(r.startedAt) > Date.now() + 86_400_000) issue('startedAt is in the future');
  if (r.jit === 'off-lockdown' && r.webAssembly) issue('labelled Lockdown Mode, but WebAssembly was available, so Lockdown was not active');
}

/** Pages v4-v9: one run per result, kind "phone-bench" (renamed results say "device-bench"). */
const single = z.object({
  kind: z.enum(['phone-bench', 'device-bench']), pageVersion: z.enum(['4', '5', '6', '7', '8', '9']), ...device, ...run,
  count: z.union([z.literal(1000), z.literal(5000), z.literal(10000), z.literal(100000)]),
}).strict().superRefine((r, ctx) => {
  const issue: Issue = message => ctx.addIssue({ code: 'custom', message });
  if (r.pageVersion === '9' && (!r.deviceClass || !r.detected.deviceClass)) issue('pages from v9 record deviceClass');
  if (r.count > BENCH_COUNT && r.engine !== 'wasm') issue('counts above the fixture repeat it and are for the wasm engine only');
  checkRun(r, issue); checkDevice(r, issue);
});

/** Pages from v10: every run of one device in one submission. */
const multi = z.object({
  kind: z.literal('device-bench'), pageVersion: z.enum(['10', PAGE_VERSION]), ...device, deviceClass: z.enum(DEVICE_CLASSES), deviceUnknown: z.boolean().optional(),
  runs: z.array(z.object({ ...run, count: z.number().int().min(1000).max(1_000_000).multipleOf(1000) }).strict()).min(1).max(12),
}).strict().superRefine((r, ctx) => {
  r.runs.forEach((x, i) => checkRun(x, message => ctx.addIssue({ code: 'custom', path: ['runs', i], message })));
  checkDevice(r, message => ctx.addIssue({ code: 'custom', message }));
  // From v11 a browser-detected name ("Linux PC (x86-64)") needs the model, or an explicit unknown.
  if (r.pageVersion !== '10' && r.deviceUnknown === undefined) ctx.addIssue({ code: 'custom', path: ['deviceUnknown'], message: 'required from page v11' });
  if (r.pageVersion !== '10' && isGeneric(r.device) && !r.deviceUnknown) ctx.addIssue({ code: 'custom', path: ['device'], message: `"${r.device}" names no CPU or model: name it, or mark it unknown` });
});

export const resultSchema = z.union([multi, single]);
export type BenchResult = z.infer<typeof resultSchema>;

/** Extracts the result JSON and the credit checkbox from an issue-form body. */
export function fromIssue(body: string): { json: string; credit: boolean } {
  const block = /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(body);
  const json = block?.[1] ?? body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1);
  return { json, credit: /- \[[xX]\] Record my GitHub handle/.test(body) };
}

export function validate(json: string): { ok: true; result: BenchResult } | { ok: false; errors: string[] } {
  let value: unknown;
  try { value = JSON.parse(json); } catch { return { ok: false, errors: ['not valid JSON'] }; }
  // Report against the format the page version claims, not the union's combined errors.
  const v = (value as { pageVersion?: unknown })?.pageVersion;
  const parsed = (v === PAGE_VERSION || v === '10' ? multi : v && ['4', '5', '6', '7', '8', '9'].includes(String(v)) ? single : resultSchema).safeParse(value);
  return parsed.success ? { ok: true, result: parsed.data } : { ok: false, errors: parsed.error.issues.map(i => `${i.path.join('.') || 'result'}: ${i.message}`) };
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const path = args.find(a => !a.startsWith('--') && !['--author', '--source'].includes(args[args.indexOf(a) - 1]!));
  if (!path) throw new Error('usage: bun run device-bench:record FILE [--issue] [--author LOGIN] [--source LABEL]');
  const raw = readFileSync(path, 'utf8');
  const { json, credit } = args.includes('--issue') ? fromIssue(raw) : { json: raw, credit: args.includes('--author') };
  const checked = validate(json);
  if (!checked.ok) { console.log(`Rejected:\n${checked.errors.map(e => `- ${e}`).join('\n')}`); process.exit(1); }
  const author = args.includes('--author') ? args[args.indexOf('--author') + 1] : undefined;
  const result = checked.result;
  // Credit: the submitter's handle on opt-in, or a maintainer's --source label for results recorded by hand.
  const source = args.includes('--source') ? args[args.indexOf('--source') + 1] ?? null : credit && author ? `@${author}` : null;
  const slug = result.device.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const dir = new URL('../../data/device-bench/', import.meta.url).pathname;
  mkdirSync(dir, { recursive: true });
  const tail = 'runs' in result ? `${result.runs.length}-runs` : `${result.engine}-${result.count}`;
  const file = `${dir}${result.startedAt.replace(/[:.]/g, '-')}-${slug}-${tail}-${result.jit}.json`;
  writeFileSync(file, `${JSON.stringify({ ...result, source }, null, 2)}\n`);
  console.log(`Accepted: ${file.slice(file.indexOf('data/'))}`);
}
