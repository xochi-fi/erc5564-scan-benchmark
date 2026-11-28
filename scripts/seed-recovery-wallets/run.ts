// Runs each wallet's published key derivation on the public test mnemonic, offline, with two signer libraries
// (viem and ethers) on seven chains. Writes data/seed-recovery/wallets.json.
//   cd scripts/seed-recovery-wallets && bun install && bun run run.ts
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, writeFileSync } from 'node:fs';
import { generateKeysFromSignature } from '@scopelift/stealth-address-sdk';
import { generateFluidkeyMessage, generateKeysFromSignature as fluidkeyKeys } from '@fluidkey/stealth-account-kit';
import { Umbra } from '@umbracash/umbra-js';
import { HDNodeWallet, SigningKey, Wallet } from 'ethers';
import { hexToBytes, type Hex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { CHAIN_IDS, MNEMONIC, WALLETS } from '../../src/seed-recovery/derive.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
process.env.MAINNET_RPC_URL ??= 'http://127.0.0.1:9';
const KOHAKU = { repo: 'https://github.com/kassandraoftroy/kohaku-cli', commit: '0b5835ea05fc1c19ae676ba73502aad5cb1646c3', dir: new URL('node_modules/kohaku-cli-src', import.meta.url).pathname };

type Signer = { address: string; sign: (message: string | Uint8Array) => Promise<Hex> };
const viemAccount = mnemonicToAccount(MNEMONIC);
const ethersWallet = Wallet.fromPhrase(MNEMONIC);
const SIGNERS: Record<string, Signer> = {
  viem: { address: viemAccount.address, sign: m => viemAccount.signMessage({ message: typeof m === 'string' ? m : { raw: m } }) },
  ethers: { address: ethersWallet.address, sign: async m => (await ethersWallet.signMessage(m)) as Hex },
};
/** Umbra returns uncompressed keys; compare compressed. */
const id = (k: { spendingPublicKey: string; viewingPublicKey: string }) => [k.spendingPublicKey, k.viewingPublicKey].map(p => SigningKey.computePublicKey(p, true)).join(':');

/** Umbra's own generatePrivateKeys, with a provider that answers getNetwork and personal_sign locally. The constructor
 * knows no Gnosis config; generatePrivateKeys reads the chain from the provider, so build it for chain 1. */
async function umbra(chainId: number, signer: Signer) {
  const ethers5 = createRequire(createRequire(import.meta.url).resolve('@umbracash/umbra-js'))('ethers');
  // Never contacted: the provider is replaced below before any call.
  const u = new Umbra(new ethers5.providers.StaticJsonRpcProvider('http://127.0.0.1:9', 1), { chainId: 1, umbraAddress: '0xFb2dc580Eed955B528407b4d36FfaFe3da685401', batchSendAddress: null, startBlock: 0, subgraphUrl: '' } as any);
  (u as any).provider = { getNetwork: async () => ({ chainId }), send: async (_: string, [hexMessage]: [string]) => signer.sign(hexToBytes(hexMessage as Hex)) };
  const { spendingKeyPair, viewingKeyPair } = await u.generatePrivateKeys({ getAddress: async () => signer.address } as any);
  return { spendingPublicKey: spendingKeyPair.publicKeyHex, viewingPublicKey: viewingKeyPair.publicKeyHex };
}

function kohaku() {
  if (!existsSync(KOHAKU.dir)) {
    execFileSync('git', ['clone', '--quiet', KOHAKU.repo, KOHAKU.dir]);
    execFileSync('git', ['-C', KOHAKU.dir, 'checkout', '--quiet', KOHAKU.commit]);
    execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: KOHAKU.dir, stdio: 'ignore' });
  }
  return import(`${KOHAKU.dir}/src/lib/stealth/keys.ts`) as Promise<{ deriveStealthKeypair(m: string, c?: bigint): { spendingPublicKey: string; viewingPublicKey: string } }>;
}

const RUNS: Record<string, { source: string; keys: (chainId: number, signer: Signer) => Promise<{ spendingPublicKey: string; viewingPublicKey: string }> }> = {
  'ScopeLift SDK example': { source: '@scopelift/stealth-address-sdk@1.0.0-beta.5, example message at 88bcc27',
    keys: async (c, s) => generateKeysFromSignature(await s.sign(`Generate Stealth Meta-Address on ${c} chain`)) },
  Umbra: { source: '@umbracash/umbra-js@0.2.2', keys: umbra },
  'Fluidkey (PIN 0000)': { source: '@fluidkey/stealth-account-kit@1.1.1',
    keys: async (_c, s) => {
      const k = fluidkeyKeys(await s.sign(generateFluidkeyMessage({ pin: '0000', address: s.address }).message) as Hex);
      return { spendingPublicKey: new SigningKey(k.spendingPrivateKey).publicKey, viewingPublicKey: new SigningKey(k.viewingPrivateKey).publicKey };
    } },
};

if (import.meta.main) {
  const { deriveStealthKeypair } = await kohaku();
  const kohakuViaEthers = (path: string) => HDNodeWallet.fromPhrase(MNEMONIC, undefined, path).signingKey.compressedPublicKey;
  RUNS['kohaku-cli (BIP-32 paths)'] = { source: `kohaku-cli@${KOHAKU.commit.slice(0, 7)} (0.1.10), not on npm`,
    keys: async (c, s) => s === SIGNERS.viem ? deriveStealthKeypair(MNEMONIC, BigInt(c))
      : { spendingPublicKey: kohakuViaEthers("m/44'/60'/0'/5564'/1'/0'"), viewingPublicKey: kohakuViaEthers("m/44'/60'/0'/5564'/1'/1'") } };
  const rows = [];
  for (const [wallet, run] of Object.entries(RUNS)) {
    const per: Record<string, string[]> = {};
    for (const [name, signer] of Object.entries(SIGNERS)) per[name] = await Promise.all(CHAIN_IDS.map(async c => id(await run.keys(c, signer))));
    const reimplemented = await Promise.all(CHAIN_IDS.map(async c => id(await WALLETS[wallet]!(c))));
    rows.push({ wallet, source: run.source, chains: CHAIN_IDS.length, distinctKeysAcrossChains: new Set(per.viem).size,
      signersAgree: per.viem!.every((k, i) => k === per.ethers![i]), matchesRepoDerivation: per.viem!.every((k, i) => k === reimplemented[i]) });
  }
  writeFileSync(`${ROOT}data/seed-recovery/wallets.json`, `[\n${rows.map(r => JSON.stringify(r)).join(',\n')}\n]\n`);
  console.log(rows);
}
