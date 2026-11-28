import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { html, packedFixture } from '../src/device-bench/build.ts';
import { detectApp } from '../src/device-bench/detect.ts';
import { runScan } from '../src/device-bench/scan.ts';

describe('device bench', () => {
  test('both engines find exactly the scheduled matches in the packed fixture', async () => {
    const fixture = await packedFixture(join(await mkdtemp(join(tmpdir(), 'device-bench-')), 'fx'), 60, 7);
    for (const engine of ['crypto', 'sdk']) {
      const r = await runScan(fixture, engine, 60, 25);
      expect(r.verified).toBe(true);
      expect(r.matches).toEqual([0, 7, 14, 21, 28, 35, 42, 49, 56]);
    }
    // Counts above the fixture repeat it, and the oracle shifts with each pass.
    const repeated = await runScan(fixture, 'crypto', 120, 20);
    expect(repeated.verified).toBe(true);
    expect(repeated.matches.slice(9, 11)).toEqual([60, 67]);
    const page = html();
    expect(page).toContain("connect-src 'none'");
    expect(page).not.toMatch(/<script[^>]+src=|<link[^>]+href=|https?:\/\//);
  });
});

import { deviceLabel, fromHints, iphoneCandidates, jitGuess, parseUserAgent, suggestModel } from '../src/device-bench/detect.ts';
describe('device bench detection', () => {
  test('parses common user agents', () => {
    const ios = parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1');
    expect(ios).toEqual({ os: 'iOS', osVersion: '18.1', browser: 'Safari', browserVersion: '18.1', device: 'iPhone', deviceClass: 'phone', arch: null });
    const android = parseUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36');
    expect(android).toMatchObject({ os: 'Android', osVersion: '14', browser: 'Chrome', device: 'Pixel 8', deviceClass: 'phone' });
    expect(parseUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15')).toMatchObject({ os: 'Linux', browser: 'Safari', arch: 'x86-64', deviceClass: 'laptop/desktop' });
  });
  test('suggests a likely CPU or model from browser hints, as a guess', () => {
    const h = (renderer: string | null, extra = {}) => ({ renderer, threads: 24, memoryGiB: 8, arch: 'x86-64', bitness: '64', model: null, platformVersion: null, screen: '2560x1440@1', ...extra });
    expect(suggestModel('macOS', h('ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)'))).toEqual({ label: 'Apple M2 Pro (guess)', name: 'Apple M2 Pro' });
    expect(suggestModel('macOS', h('Apple GPU'))?.name).toBe('Mac with Apple silicon');
    expect(suggestModel('Linux', h('Mesa Intel(R) Graphics (RPL-S)'))).toEqual({ label: 'Intel, 24 threads, Intel graphics (guess: 13th/14th-gen Core desktop i7/i9)', name: 'Intel 13th/14th-gen Core desktop i7/i9, 24 threads' });
    expect(suggestModel('Windows', h('ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)'))?.label).toBe('Intel, 24 threads, UHD Graphics 770 (guess: 13th/14th-gen Core desktop i7/i9)');
    expect(suggestModel('Linux', h('AMD Radeon Graphics (radeonsi, rembrandt, LLVM 17.0.6, DRM 3.54, 6.8.0)', { threads: 16 }))?.name).toBe('AMD Ryzen, 16 threads');
    expect(suggestModel('Android', h(null, { model: 'Pixel 8' }))?.name).toBe('Pixel 8');
    for (const r of ['NVIDIA GeForce RTX 4090/PCIe/SSE2', 'AMD Radeon RX 6800 XT', 'llvmpipe (LLVM 17.0.6, 256 bits)', null]) expect(suggestModel('Linux', h(r))).toBeNull();
  });
  test('labels desktops and tablets, with the CPU only where it is real', () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
    expect(parseUserAgent(mac)).toMatchObject({ os: 'macOS', device: 'Mac', deviceClass: 'laptop/desktop', arch: null });
    expect(parseUserAgent(mac, 5)).toMatchObject({ os: 'iPadOS', device: 'iPad', deviceClass: 'tablet' });
    expect(parseUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36')).toMatchObject({ device: 'Linux PC', arch: null });
    expect(parseUserAgent('Mozilla/5.0 (X11; Linux aarch64; rv:140.0) Gecko/20100101 Firefox/140.0')).toMatchObject({ browser: 'Firefox', arch: 'arm64' });
    expect(parseUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0')).toMatchObject({ os: 'Windows', device: 'Windows PC', browser: 'Edge', arch: null });
    expect(parseUserAgent('Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36').deviceClass).toBe('tablet');
    expect(fromHints('Windows', { architecture: 'arm', bitness: '64', platformVersion: '15.0.0' })).toEqual({ arch: 'arm64', osVersion: '11' });
    expect(fromHints('macOS', { architecture: 'arm', bitness: '64', platformVersion: '15.1.0' })).toEqual({ arch: 'arm64', osVersion: '15.1' });
    expect(fromHints('Linux', { architecture: 'x86', bitness: '64', platformVersion: '' })).toEqual({ arch: 'x86-64', osVersion: null });
    expect(deviceLabel('Linux PC', 'x86-64')).toBe('Linux PC (x86-64)');
  });
  test('labels in-app and privacy browsers', () => {
    expect(detectApp('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Ddg/18.1 Safari/604.1', false)).toBe('DuckDuckGo 18.1');
    expect(detectApp('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', false)).toBe('In-app browser (iOS WebView)');
    expect(detectApp('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', true)).toBe('Brave');
    expect(detectApp('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', false)).toBeNull();
  });
  test('maps iPhone screens in either orientation to models', () => {
    expect(iphoneCandidates(393, 852, 3)[0]).toContain('15 Pro');
    expect(iphoneCandidates(852, 393, 3)).toEqual(iphoneCandidates(393, 852, 3));
    expect(iphoneCandidates(414, 896, 2)[0]).toContain('XR');
    expect(iphoneCandidates(1000, 1000, 1)).toEqual([]);
  });
  test('guesses Lockdown Mode only from missing WebAssembly on iOS', () => {
    expect(jitGuess('iOS', false).jitGuess).toBe('off-lockdown');
    expect(jitGuess('iOS', true).jitGuess).toBe('on');
    expect(jitGuess('Linux', false).jitGuess).toBe('unknown');
  });
});

import { fromIssue, validate } from '../src/device-bench/record.ts';
import { byMachine, entries, HOSTS, hostOf, isGeneric, machineName, models, novelty, runsOf } from '../src/device-bench/recorded.ts';
import { PAGE_VERSION, BENCH_PACKED_SHA256 } from '../src/device-bench/build.ts';
describe('device bench result validation', () => {
  const device = {
    startedAt: '2026-11-28T01:00:00.000Z', device: 'iPhone 15', deviceClass: 'phone', os: 'iOS 18.1', browser: 'Safari 18.1', jit: 'on', notes: null,
    detected: { os: 'iOS', osVersion: '18.1', browser: 'Safari', browserVersion: '18.1', device: 'iPhone', deviceClass: 'phone', arch: null, app: null, deviceCandidates: ['iPhone 16, 15, 15 Pro, 14 Pro'], jitGuess: 'on', jitReason: 'x', uaChModel: null, uaChPlatform: null, uaChPlatformVersion: null },
    userAgent: 'Mozilla/5.0 (iPhone)', screen: { width: 393, height: 852, devicePixelRatio: 3 }, hardwareConcurrency: 6, webAssembly: true, secureContext: true,
    seed: 'phone-bench:v1', fixtureSha256: '63ea0c665c7c8a98fe1643ccddc979c2407fc7748aad87e3addd091c8ff50444', packedSha256: BENCH_PACKED_SHA256,
  };
  const run = { engine: 'crypto', count: 1000, chunk: 250, worker: true, scanMs: 1500, msPerAnnouncement: 1.5, matches: 1, expectedMatches: 1, verified: true };
  const good = { kind: 'device-bench', pageVersion: PAGE_VERSION, ...device, deviceUnknown: false, runs: [run, { ...run, engine: 'wasm', count: 137000, scanMs: 4110, msPerAnnouncement: 0.03, matches: 137, expectedMatches: 137 }] };
  const legacy = { kind: 'phone-bench', pageVersion: '9', ...device, ...run };
  test('accepts a well-formed submission and reads it from an issue form body', () => {
    expect(validate(JSON.stringify(good)).ok).toBe(true);
    const body = `### Result JSON\n\n\`\`\`json\n${JSON.stringify(good, null, 2)}\n\`\`\`\n\n### Credit\n\n- [X] Record my GitHub handle with the result`;
    const parsed = fromIssue(body);
    expect(parsed.credit).toBe(true);
    expect(validate(parsed.json).ok).toBe(true);
    expect(runsOf(good).map(r => [r.device, r.engine, r.count])).toEqual([['iPhone 15', 'crypto', 1000], ['iPhone 15', 'wasm', 137000]]);
  });
  test('rejects tampered or implausible submissions', () => {
    const bad = (r: Partial<typeof run>) => ({ ...good, runs: [run, { ...run, ...r }] });
    for (const change of [{ jit: 'off-lockdown' }, { packedSha256: '0'.repeat(64) }, { extra: 1 }, { deviceClass: undefined }, { deviceClass: 'watch' }, { kind: 'phone-bench' }, { runs: [] },
      bad({ verified: false }), bad({ matches: 2 }), bad({ msPerAnnouncement: 0.5 }), bad({ count: 1500 }), bad({ scanMs: 5, msPerAnnouncement: 0.005 })]) {
      expect(validate(JSON.stringify({ ...good, ...change })).ok).toBe(false);
    }
  });
  test('from v11, a browser-detected name needs the model or an explicit unknown; v10 does not', () => {
    for (const name of ['Linux PC (x86-64)', 'Mac', 'iPhone 16, 15 (guess: pick one)', 'Windows PC (arm64)']) {
      expect(validate(JSON.stringify({ ...good, device: name })).ok).toBe(false);
      expect(validate(JSON.stringify({ ...good, device: name, deviceUnknown: true })).ok).toBe(true);
      const { deviceUnknown: _, ...v10 } = { ...good, pageVersion: '10', device: name };
      expect(validate(JSON.stringify(v10)).ok).toBe(true);
    }
    const { deviceUnknown: _, ...missing } = good;
    expect(validate(JSON.stringify(missing)).ok).toBe(false);
    expect(validate(JSON.stringify({ ...good, device: 'i7-13700K (Bazzite)' })).ok).toBe(true);
  });
  test('still accepts single-run results from pages v4-v9 and every recorded result', () => {
    expect(validate(JSON.stringify(legacy)).ok).toBe(true);
    expect(validate(JSON.stringify({ ...legacy, kind: 'device-bench' })).ok).toBe(true);
    for (const change of [{ count: 2000 }, { deviceClass: undefined }, { engine: 'sdk', count: 100000, scanMs: 150000, msPerAnnouncement: 1.5, matches: 100, expectedMatches: 100 }]) {
      expect(validate(JSON.stringify({ ...legacy, ...change })).ok).toBe(false);
    }
    const dir = new URL('../data/device-bench/', import.meta.url).pathname;
    for (const f of readdirSync(dir).filter(f => f.endsWith('.json'))) {
      const { source: _, ...r } = JSON.parse(readFileSync(dir + f, 'utf8'));
      expect(validate(JSON.stringify(r)).ok).toBe(true);
    }
  });
});

describe('device bench recorded results', () => {
  test('groups a machine\'s browsers, keeps unknown machines apart, and knows the benchmark hosts', () => {
    const row = (device: string, browser: string, ms: number, extra = {}) => ({ device, os: 'Linux', browser, jit: 'on', userAgent: '', engine: 'sdk', count: 4000, msPerAnnouncement: ms, ...extra });
    const list = byMachine(entries([row('A', 'Firefox 1', 1), row('B', 'Chrome 1', 1.1), row('a', 'Chrome 1', 1.3), row('Linux PC', 'Firefox 1', 0.9, { deviceUnknown: true, startedAt: 'x' }), row('Linux PC', 'Firefox 1', 0.95, { deviceUnknown: true, startedAt: 'y' })]));
    expect(list.map(e => [machineName(e), e.ms.sdk])).toEqual([['Linux PC, model unknown', 0.9], ['Linux PC, model unknown', 0.95], ['A', 1], ['a', 1.3], ['B', 1.1]]);
    expect(novelty(list, { device: 'A', os: 'Linux', browser: 'Safari 26', jit: 'on' }, ['sdk']).text).toStartWith('Known machine, new browser');
    expect(novelty(list, { device: 'Linux PC', os: 'Linux', browser: 'Firefox 1', jit: 'on' }, ['sdk']).status).toBe('new');
    expect(hostOf(' i7-13700k (bazzite)')?.label).toBe('bazzite');
    expect([isGeneric('Linux PC (x86-64)'), isGeneric('Mac'), isGeneric('K'), isGeneric('Pixel 8'), isGeneric('M2 MacBook Air')]).toEqual([true, true, true, false, false]);
    const methods = readFileSync(new URL('../METHODS.md', import.meta.url), 'utf8');
    for (const h of HOSTS) expect(methods).toContain(h.short === 'Cortex-A76' ? 'RK3588' : h.short);
  });
  const r = (device: string, browser: string, engine: string, count: number, ms: number, jit = 'on') => ({ device, os: 'iOS 18.7', browser, jit, userAgent: '', engine, count, msPerAnnouncement: ms });
  const recorded = entries([r('iPhone 17 Pro', 'DuckDuckGo 27.2', 'sdk', 1000, 0.6), r('iPhone 17 Pro', 'DuckDuckGo 27.2', 'sdk', 10000, 0.54), r('iPhone 17 Pro', 'DuckDuckGo 27.2', 'wasm', 10000, 0.087),
    { device: 'Pixel 8', os: 'Android 14', browser: 'Chrome 131', jit: 'on', runs: [{ engine: 'sdk', count: 3000, msPerAnnouncement: 0.9 }] }]);
  const me = { device: 'iPhone 17 Pro', os: 'iOS 18.7', browser: 'DuckDuckGo 27.3', jit: 'on' };
  test('keeps the longest run per engine and sorts fastest first', () => {
    expect(recorded.map(e => [e.device, e.ms.sdk])).toEqual([['iPhone 17 Pro', 0.54], ['Pixel 8', 0.9]]);
  });
  test('says what is new: the device, the browser, an engine, or nothing', () => {
    expect(novelty(recorded, { ...me, device: 'Galaxy S25' }, ['sdk']).status).toBe('new');
    expect(novelty(recorded, { ...me, device: ' iphone  17 PRO ' }, ['sdk', 'wasm']).status).toBe('covered');
    expect(novelty(recorded, { ...me, browser: 'Safari 18.7' }, ['sdk']).text).toContain('not in Safari');
    expect(novelty(recorded, { ...me, jit: 'off-lockdown' }, ['sdk']).text).toContain('JIT off');
    expect(novelty(recorded, me, ['sdk', 'crypto', 'wasm']).text).toContain('not crypto');
    expect(novelty(recorded, { ...me, device: 'iPhone 17, 17 Pro, 16 Pro (guess: pick one)' }, ['sdk']).text).toContain('(iPhone 17 Pro)');
    const guess = novelty(recorded, { ...me, device: 'iPhone 16, 15 (guess: pick one)' }, ['sdk']);
    expect([guess.status, guess.text]).toEqual(['new', 'No result yet for any of: iPhone 16, iPhone 15. Yours would be the first.']);
    expect(models('Linux PC (x86-64)')).toEqual({ names: ['Linux PC (x86-64)'], guess: false });
    expect(runsOf({ device: 'x', runs: [{ engine: 'sdk' }, { engine: 'wasm' }] }).map(x => x.engine)).toEqual(['sdk', 'wasm']);
  });
});
