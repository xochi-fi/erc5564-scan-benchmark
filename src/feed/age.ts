// `bun run src/feed/age.ts VERIFY PREVIOUS BUILD_A BUILD_B`: dates each chain's agreed block in verify.json, so a client
// (and a figure's as-of date) can tell a fresh feed from a stuck one, and reports chains that are not advancing.
// `advancedAt`: when the agreed block last increased (null until seen to); `unchangedRuns`: publishes in a row without an
// increase; `stoppedRuns`: per builder, runs in a row it stopped on this chain (a source with no usable answer, a
// disagreement, a time budget). One run of either is a warning; STALL_RUNS in a row fails the job after publishing.
import { readFileSync, writeFileSync } from 'node:fs';

export interface Verified { chain: string; agreedTo: number | null; pending: boolean; [key: string]: unknown }
export interface Aged { advancedAt: string | null; checkedAt: string; unchangedRuns: number; stoppedRuns: Record<string, number> }
interface BuildChain { chain: string; stop: string | null }
export interface Alert { level: 'warning' | 'error'; text: string }

export const STALL_RUNS = 2;

export function ageFeeds(now: string, current: Verified[], previous: (Verified & Partial<Aged>)[] | null, builds: { feed: string; chains: BuildChain[] }[]) {
  const alerts: Alert[] = [];
  const aged = current.map(c => {
    const before = previous?.find(p => p.chain === c.chain);
    const was = before?.agreedTo ?? null, now_ = c.agreedTo;
    const advanced = now_ !== null && was !== null && now_ > was;
    // Without a previous record nothing is known about when the block last moved; never date it "now" by default.
    const unchangedRuns = advanced || before === undefined ? 0 : (before.unchangedRuns ?? 0) + 1;
    const stoppedRuns: Record<string, number> = {};
    for (const build of builds) {
      const stop = build.chains.find(x => x.chain === c.chain)?.stop;
      stoppedRuns[build.feed] = stop ? (before?.stoppedRuns?.[build.feed] ?? 0) + 1 : 0;
      if (stop) alerts.push({ level: stoppedRuns[build.feed]! >= STALL_RUNS ? 'error' : 'warning', text: `${c.chain}: feed ${build.feed} stopped (${stoppedRuns[build.feed]} run${stoppedRuns[build.feed] === 1 ? '' : 's'} in a row): ${stop.slice(0, 200)}` });
    }
    if (was !== null && now_ !== null && now_ < was) alerts.push({ level: 'warning', text: `${c.chain}: agreed block fell from ${was} to ${now_}` });
    if (unchangedRuns >= 1) alerts.push({ level: unchangedRuns >= STALL_RUNS ? 'error' : 'warning', text: `${c.chain}: agreed block ${now_} has not increased for ${unchangedRuns} run${unchangedRuns === 1 ? '' : 's'}${before?.advancedAt ? `, last on ${before.advancedAt}` : ''}` });
    const age: Aged = { advancedAt: advanced ? now : before?.advancedAt ?? null, checkedAt: now, unchangedRuns, stoppedRuns };
    return { ...c, ...age };
  });
  return { aged, alerts };
}

/** GitHub workflow commands end at a newline; % \r \n are escaped so a provider's error text cannot inject lines. */
export const escapeCommand = (text: string) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/** A missing, empty or unparsable file is no record. */
export function readRecord(path: string | undefined): any {
  if (!path) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

if (import.meta.main) {
  const [verifyPath, previousPath, ...buildPaths] = process.argv.slice(2);
  if (!verifyPath) throw new Error('Usage: bun run src/feed/age.ts VERIFY PREVIOUS BUILD_A BUILD_B');
  const previous = readRecord(previousPath);
  const builds = buildPaths.map(readRecord).filter(b => b && Array.isArray(b.chains));
  const { aged, alerts } = ageFeeds(new Date().toISOString(), readRecord(verifyPath), Array.isArray(previous) ? previous : null, builds);
  writeFileSync(verifyPath, `${JSON.stringify(aged)}\n`);
  for (const a of alerts) console.log(`::${a.level} title=Feed not advancing::${escapeCommand(a.text)}`);
  // Errors are written for a later step, which fails the job after the healthy chains are published.
  writeFileSync(`${verifyPath}.errors`, alerts.filter(a => a.level === 'error').map(a => `${a.text.replace(/[\r\n]+/g, ' ')}\n`).join(''));
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) writeFileSync(summary, `${alerts.length ? `### Feed alerts\n\n${alerts.map(a => `- ${a.level}: ${a.text.replace(/[\r\n]+/g, ' ')}`).join('\n')}` : 'Every chain advanced.'}\n`, { flag: 'a' });
}
