// `bun run stealth-gas:sepolia check|4337|umbra`: the funded Sepolia tests, on throwaway keys the owner funds.
// Keys are read from ~/.config/erc5564-bench/ and never printed or written elsewhere. Every write checks chain id
// 11155111 first. Writes data/stealth-gas/sepolia-<test>.json: gas, fees and the fields each service received.
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { getPublicKey, getSharedSecret, ProjectivePoint, CURVE } from '@noble/secp256k1';
import {
  computeStealthKey, generateStealthAddress, generateStealthMetaAddressFromKeys,
} from '@scopelift/stealth-address-sdk';
import {
  concat, decodeFunctionData, createPublicClient, createWalletClient, encodeAbiParameters, encodeFunctionData, erc20Abi, http, keccak256, maxUint256,
  pad, parseAbi, parseErc6492Signature, sha256, toHex, type Hex,
} from 'viem';
import { privateKeyToAccount, publicKeyToAddress } from 'viem/accounts';
import { createBundlerClient, entryPoint08Address, toSimple7702SmartAccount } from 'viem/account-abstraction';
import { sepolia } from 'viem/chains';
import { ANNOUNCER } from '../shared/announcer.ts';
import { FAKE_PAYMASTER_CODE, mapSlot, PAYMASTER, SIMPLE_7702, UMBRA } from './run.ts';

const CHAIN_ID = 11155111;
const OUT = new URL('../../data/stealth-gas/', import.meta.url).pathname;
const RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
// Public, keyless bundlers. Pimlico is the default; BUNDLER=candide selects Candide's public endpoint.
const BUNDLERS: Record<string, { name: string; url: string }> = {
  pimlico: { name: 'Pimlico public bundler', url: 'https://public.pimlico.io/v2/11155111/rpc' },
  candide: { name: 'Candide public bundler', url: 'https://api.candide.dev/public/v3/11155111' },
};
const bundlerChoice = BUNDLERS[process.env.BUNDLER ?? 'pimlico']!;
const BUNDLER = bundlerChoice.url;
const UMBRA_API = 'https://mainnet.api.umbra.cash';
export const USDC: Hex = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
export const CIRCLE_PAYMASTER: Hex = '0x3BA9A96eE3eFf3A69E2B18886AcF52027EFF8966';
const DIR = `${homedir()}/.config/erc5564-bench`;

const read = (file: string) => JSON.parse(readFileSync(`${DIR}/${file}`, 'utf8')) as Record<string, Hex>;
const { funder: funderKey } = read('sepolia.key');
const { spending, viewing } = read('sepolia-stealth.key');
const funder = privateKeyToAccount(funderKey!);
const acceptor = privateKeyToAccount(viewing!).address; // a third throwaway address receives every spend

const pub = createPublicClient({ chain: sepolia, transport: http(RPC) });
const wallet = createWalletClient({ account: funder, chain: sepolia, transport: http(RPC) });
async function guard(client: { getChainId: () => Promise<number> } = pub) {
  const id = await client.getChainId();
  if (id !== CHAIN_ID) throw new Error(`refusing: chain id ${id}, not ${CHAIN_ID}`);
}
async function send(tx: { to: Hex; data?: Hex; value?: bigint }) {
  await guard();
  const hash = await wallet.sendTransaction({ ...tx, chain: sepolia });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`reverted: ${hash}`);
  return { hash, gasUsed: Number(receipt.gasUsed), effectiveGasPrice: Number(receipt.effectiveGasPrice) };
}

/** What a service saw: method, URL and request field names, with values of the identifying fields. */
const seen: unknown[] = [];
async function logRequest(service: string, request: Request) {
  const body = await request.clone().text().catch(() => '');
  let parsed: any = null;
  try { parsed = JSON.parse(body); } catch { /* not JSON */ }
  const rpcParams = parsed?.params?.[0];
  seen.push({
    service, method: parsed?.method ?? request.method, url: request.url.split('?')[0],
    headers: [...request.headers.keys()].sort(),
    fields: parsed?.method ? (rpcParams && typeof rpcParams === 'object' ? Object.keys(rpcParams).sort() : []) : parsed ? Object.keys(parsed).sort() : [],
    sender: rpcParams?.sender ?? parsed?.stealthAddr ?? null,
  });
}

// Scheme-1 stealth address for the 4337 test. The ephemeral key is derived from the spending key, so a rerun finds it.
function erc5564Stealth(label = 'erc5564-ephemeral-a') {
  const spendingPublicKey = toHex(getPublicKey(spending!.slice(2), true));
  const viewingPublicKey = toHex(getPublicKey(viewing!.slice(2), true));
  const meta = generateStealthMetaAddressFromKeys({ spendingPublicKey, viewingPublicKey });
  const ephemeralPrivateKey = Uint8Array.from(Buffer.from(keccak256(concat([spending!, toHex(label)])).slice(2), 'hex'));
  const { stealthAddress, ephemeralPublicKey, viewTag } = generateStealthAddress({ stealthMetaAddressURI: `st:eth:${meta}`, schemeId: 1, ephemeralPrivateKey });
  const key = computeStealthKey({ ephemeralPublicKey, schemeId: 1, spendingPrivateKey: spending!, viewingPrivateKey: viewing! }) as Hex;
  if (privateKeyToAccount(key).address.toLowerCase() !== stealthAddress.toLowerCase()) throw new Error('stealth key mismatch');
  return { address: stealthAddress as Hex, ephemeralPublicKey: ephemeralPublicKey as Hex, viewTag: viewTag as Hex, key };
}

// Umbra stealth address, as umbra-js derives it: spending key times a random number, which is encrypted to the viewing key.
function umbraStealth() {
  const scalar = (label: string) => (BigInt(keccak256(concat([spending!, toHex(label)]))) % (CURVE.n - 1n)) + 1n;
  const r = scalar('umbra-random'), e = scalar('umbra-ephemeral');
  const point = ProjectivePoint.fromHex(getPublicKey(spending!.slice(2), false)).multiply(r);
  const address = publicKeyToAddress(toHex(point.toRawBytes(false)));
  const ephemeral = ProjectivePoint.BASE.multiply(e);
  const shared = getSharedSecret(pad(toHex(e)).slice(2), getPublicKey(viewing!.slice(2), true), true);
  const ciphertext = pad(toHex(r ^ BigInt(sha256(toHex(shared.slice(1)))))) as Hex;
  const key = pad(toHex((BigInt(spending!) * r) % CURVE.n)) as Hex;
  if (privateKeyToAccount(key).address !== address) throw new Error('umbra stealth key mismatch');
  return { address, key, pkx: pad(toHex(ephemeral.x)) as Hex, ciphertext };
}

const usdcBalance = (a: Hex) => pub.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [a] });
const ANNOUNCER_ABI = parseAbi(['function announce(uint256 schemeId, address stealthAddress, bytes ephemeralPubKey, bytes metadata)']);
const UMBRA_ABI = parseAbi(['function toll() view returns (uint256)', 'function tokenPayments(address,address) view returns (uint256)',
  'function sendToken(address _receiver, address _tokenAddr, uint256 _amount, bytes32 _pkx, bytes32 _ciphertext) payable']);
const PERMIT_ABI = parseAbi(['function nonces(address) view returns (uint256)', 'function name() view returns (string)', 'function version() view returns (string)']);

async function check() {
  await guard();
  const a = erc5564Stealth(), b = umbraStealth();
  const eth = await pub.getBalance({ address: funder.address });
  console.log({ chainId: await pub.getChainId(), funder: funder.address, funderEth: eth, funderUsdc: await usdcBalance(funder.address),
    stealth4337: a.address, stealth4337Usdc: await usdcBalance(a.address), stealthUmbra: b.address, acceptor });
}

/** `networkFee`: bid the network's base fee and tip instead of the bundler's suggestion, from a fresh stealth address. */
async function test4337(dry = false, ownEth = false, networkFee = false) {
  const a = erc5564Stealth(ownEth ? 'erc5564-ephemeral-eth' : networkFee ? (process.env.STEALTH_LABEL ?? 'erc5564-ephemeral-b') : 'erc5564-ephemeral-a');
  // The prefund is priced at the bid: at the bundler's ~1 gwei it needs several USDC.
  const PAYMENT = networkFee ? 2_000_000n : 10_000_000n;
  let bid: Record<string, string> | null = null;
  const owner = privateKeyToAccount(a.key);
  const steps: Record<string, unknown> = {};
  // Pay the stealth address like an ERC-5564 sender: a USDC transfer and an announcement.
  if (ownEth && !dry && await pub.getBalance({ address: a.address }) < 2_000_000_000_000_000n) {
    // The funding baseline: the stealth address gets ETH from another address and pays the EntryPoint itself.
    steps.funding = await send({ to: a.address, value: 3_000_000_000_000_000n });
  } else if (!process.env.NO_PAY && !ownEth && !dry && await usdcBalance(a.address) < PAYMENT) {
    // The paymaster's prefund is priced at the bundler's gas price, about 1 gwei here: it needs several USDC.
    const has = await usdcBalance(a.address);
    steps[has ? 'topUp' : 'payment'] = await send({ to: USDC, data: encodeTransfer(a.address, PAYMENT - has) });
    if (!has) {
      const metadata = concat([a.viewTag, '0xa9059cbb', USDC, pad(toHex(PAYMENT))]);
      steps.announce = await send({ to: ANNOUNCER as Hex, data: encodeAnnounce(a.address, a.ephemeralPublicKey, metadata) });
    }
  }
  const account = await toSimple7702SmartAccount({ client: pub, owner });
  const [name, version] = await Promise.all([
    pub.readContract({ address: USDC, abi: PERMIT_ABI, functionName: 'name' }),
    pub.readContract({ address: USDC, abi: PERMIT_ABI, functionName: 'version' })]);
  const permitAmount = PAYMENT - 1_000_000n;
  // Circle Paymaster v0.8 (permissionless): mode 0, token, permit amount, EIP-2612 permit to the paymaster.
  const paymasterData = async () => {
    const nonce = await pub.readContract({ address: USDC, abi: PERMIT_ABI, functionName: 'nonces', args: [account.address] });
    const signature = await account.signTypedData({
      domain: { name, version, chainId: CHAIN_ID, verifyingContract: USDC }, primaryType: 'Permit',
      types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
      message: { owner: account.address, spender: CIRCLE_PAYMASTER, value: permitAmount, nonce, deadline: maxUint256 },
    });
    const { signature: inner } = parseErc6492Signature(signature);
    // Verification gas comes from the bundler's estimate (Sepolia needs far more than the quickstart's 200,000);
    // the paymaster itself requires a post-op limit of at least 35,000.
    return { paymaster: CIRCLE_PAYMASTER, paymasterPostOpGasLimit: 35_000n, paymasterData: concat([toHex(0, { size: 1 }), USDC, pad(toHex(permitAmount)), inner]) };
  };
  const bundler = createBundlerClient({
    account, client: pub, transport: http(BUNDLER, { onFetchRequest: r => logRequest(bundlerChoice.name, r) }),
    ...ownEth ? {} : { paymaster: { getPaymasterStubData: async () => ({ ...await paymasterData(), isFinal: false }), getPaymasterData: paymasterData } },
    userOperation: { estimateFeesPerGas: async ({ bundlerClient }) => {
      if (networkFee && bundlerChoice.url !== BUNDLERS.pimlico!.url) {
        const baseFee = (await pub.getBlock()).baseFeePerGas!, tip = await pub.estimateMaxPriorityFeePerGas();
        bid = { baseFee: baseFee.toString(), tip: tip.toString(), bundler: bundlerChoice.name };
        return { maxFeePerGas: baseFee * 2n + tip, maxPriorityFeePerGas: tip };
      }
      const { standard } = await bundlerClient.request({ method: 'pimlico_getUserOperationGasPrice' as never }) as { standard: Record<string, Hex> };
      if (!networkFee) return { maxFeePerGas: BigInt(standard.maxFeePerGas!), maxPriorityFeePerGas: BigInt(standard.maxPriorityFeePerGas!) };
      const baseFee = (await pub.getBlock()).baseFeePerGas!, tip = await pub.estimateMaxPriorityFeePerGas();
      bid = { baseFee: baseFee.toString(), tip: tip.toString(), bundlerSuggested: BigInt(standard.maxFeePerGas!).toString() };
      return { maxFeePerGas: baseFee * 2n + tip, maxPriorityFeePerGas: tip };
    } },
  });
  await guard({ getChainId: async () => Number(await bundler.request({ method: 'eth_chainId' as never })) });
  const authorization = await owner.signAuthorization({ chainId: CHAIN_ID, nonce: await pub.getTransactionCount({ address: owner.address }), address: account.authorization.address });
  const calls = [ownEth ? { to: acceptor, value: 1_000_000_000_000_000n, data: '0x' as Hex } : { to: USDC, value: 0n, data: encodeTransfer(acceptor, 1_000_000n) }];
  if (dry) {
    // Bundler-side simulation only: USDC balance slot 9 overridden, nothing sent.
    const stateOverride = [{ address: USDC, stateDiff: [{ slot: mapSlot(a.address, 9n), value: pad(toHex(2_000_000n)) }] }];
    console.log(await bundler.estimateUserOperationGas({ calls, authorization, stateOverride }));
    return null;
  }
  const before = await usdcBalance(a.address), ethBefore = await pub.getBalance({ address: a.address });
  let hash: Hex;
  try {
    // Probe or FIXED_LIMITS: fixed limits skip the bundler's estimate (Candide's runs short on Sepolia), so the bundler's fee check is reached; the paymaster then fails on 0 USDC.
    const probeLimits = process.env.NO_PAY || process.env.FIXED_LIMITS ? { callGasLimit: 300_000n, verificationGasLimit: 600_000n, preVerificationGas: 400_000n, paymasterVerificationGasLimit: 1_000_000n, paymasterPostOpGasLimit: 35_000n } : {};
    hash = await bundler.sendUserOperation({ calls, authorization, ...probeLimits });
  } catch (error) {
    // A bundler minimum shows up here; record it instead of retrying at a higher bid.
    if (!networkFee) throw error;
    return { test: '4337-network-fee', chainId: CHAIN_ID, stealth: a.address, steps, bid, rejected: String((error as any).details ?? (error as any).shortMessage ?? error).slice(0, 400), seen };
  }
  const op = await bundler.waitForUserOperationReceipt({ hash, timeout: 180_000 });
  const tx = await pub.getTransaction({ hash: op.receipt.transactionHash });
  const after = await usdcBalance(a.address), ethAfter = await pub.getBalance({ address: a.address });
  return {
    test: ownEth ? '4337-own-eth' : networkFee ? '4337-network-fee' : '4337', chainId: CHAIN_ID, bid, stealth: a.address, implementation: account.authorization.address, entryPoint: entryPoint08Address,
    paymaster: ownEth ? null : CIRCLE_PAYMASTER, steps, userOpHash: hash, tx: op.receipt.transactionHash, bundlerEoa: tx.from, success: op.success,
    gasUsed: Number(op.receipt.gasUsed), effectiveGasPrice: Number(op.receipt.effectiveGasPrice), actualGasUsed: Number(op.actualGasUsed),
    actualGasCostWei: op.actualGasCost.toString(), usdcFee: ownEth ? null : (before - after - 1_000_000n).toString(), ethSpentWei: (ethBefore - ethAfter).toString(), seen,
  };
}

async function testUmbra(dry = false) {
  const b = umbraStealth();
  const steps: Record<string, unknown> = {};
  const amount = 1_000_000n;
  if (!dry && await pub.readContract({ address: UMBRA as Hex, abi: UMBRA_ABI, functionName: 'tokenPayments', args: [b.address, USDC] }) === 0n) {
    steps.approve = await send({ to: USDC, data: encodeApprove(UMBRA as Hex, amount) });
    const toll = await pub.readContract({ address: UMBRA as Hex, abi: UMBRA_ABI, functionName: 'toll' });
    steps.sendToken = await send({ to: UMBRA as Hex, value: toll, data: encodeSendToken(b.address, amount, b.pkx, b.ciphertext) });
  }
  const api = async (path: string, init?: RequestInit) => {
    const request = new Request(`${UMBRA_API}${path}${path.includes('?') ? '&' : '?'}chainId=${CHAIN_ID}`, init);
    await logRequest('Umbra relayer API', request);
    const body = await (await fetch(request)).json() as any;
    if (body.error) throw new Error(`Umbra API ${path}: ${body.error}`);
    return body;
  };
  const estimate = await api(`/tokens/${USDC}/estimate`);
  const digest = keccak256(encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'address' }, { type: 'bytes' }],
    [BigInt(CHAIN_ID), UMBRA as Hex, acceptor, USDC, estimate.sponsorAddress, BigInt(estimate.fee), '0x0000000000000000000000000000000000000000', '0x']));
  const signature = await privateKeyToAccount(b.key).signMessage({ message: { raw: digest } });
  if (dry) {
    // Simulate the payment and the relayer's call with the funder's USDC balance and allowance overridden; nothing sent.
    const toll = await pub.readContract({ address: UMBRA as Hex, abi: UMBRA_ABI, functionName: 'toll' });
    const sig = { r: signature.slice(0, 66) as Hex, s: `0x${signature.slice(66, 130)}` as Hex, v: Number(`0x${signature.slice(130)}`) };
    const withdraw = encodeFn(parseAbi(['function withdrawTokenOnBehalf(address,address,address,address,uint256,uint8,bytes32,bytes32)']), 'withdrawTokenOnBehalf',
      [b.address, acceptor, USDC, estimate.sponsorAddress, BigInt(estimate.fee), sig.v, sig.r, sig.s]);
    const result = await pub.simulateBlocks({ blocks: [{
      stateOverrides: [{ address: funder.address, balance: 10n ** 18n }, { address: USDC, stateDiff: [
        { slot: mapSlot(funder.address, 9n), value: pad(toHex(amount)) }, { slot: mapSlot(UMBRA as Hex, mapSlot(funder.address, 10n)), value: pad(toHex(amount)) }] }],
      calls: [{ account: funder.address, to: UMBRA as Hex, value: toll, data: encodeSendToken(b.address, amount, b.pkx, b.ciphertext) },
        { account: estimate.sponsorAddress, to: UMBRA as Hex, data: withdraw }],
    }] });
    console.log(result[0]!.calls.map(c => ({ status: c.status, gasUsed: c.gasUsed, error: (c as any).error?.shortMessage })));
    return null;
  }
  await guard();
  let relay = await api(`/tokens/${USDC}/relay`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stealthAddr: b.address, acceptor, signature, sponsorFee: estimate.fee }) });
  for (let i = 0; !relay.relayTransactionHash && i < 60; i++) {
    await Bun.sleep(2000);
    relay = await api(`/tokens/${USDC}/relay/${relay.sendTransactionStatusId}`);
  }
  const receipt = await pub.waitForTransactionReceipt({ hash: relay.relayTransactionHash });
  const tx = await pub.getTransaction({ hash: relay.relayTransactionHash });
  return {
    test: 'umbra', chainId: CHAIN_ID, stealth: b.address, steps, sponsor: estimate.sponsorAddress, sponsorFee: estimate.fee,
    tx: relay.relayTransactionHash, relayerEoa: tx.from, success: receipt.status === 'success',
    gasUsed: Number(receipt.gasUsed), effectiveGasPrice: Number(receipt.effectiveGasPrice), seen,
  };
}

const encodeTransfer = (to: Hex, amount: bigint) => encodeFn(erc20Abi, 'transfer', [to, amount]);
const encodeApprove = (to: Hex, amount: bigint) => encodeFn(erc20Abi, 'approve', [to, amount]);
const encodeAnnounce = (s: Hex, eph: Hex, meta: Hex) => encodeFn(ANNOUNCER_ABI, 'announce', [1n, s, eph, meta]);
const encodeSendToken = (s: Hex, amount: bigint, pkx: Hex, ct: Hex) => encodeFn(UMBRA_ABI, 'sendToken', [s, USDC, amount, pkx, ct]);
const encodeFn = (abi: any, functionName: string, args: unknown[]): Hex => encodeFunctionData({ abi, functionName, args } as never);

/**
 * Self-run relayer, not a measurement of any relay service: a second throwaway key receives the stealth address's
 * signed ERC-2612 permit naming the relayer itself as spender, then sends permit and two transferFrom.
 */
async function testPermit() {
  const relayer = privateKeyToAccount(read('sepolia-relayer.key').relayer!);
  const relayerWallet = createWalletClient({ account: relayer, chain: sepolia, transport: http(RPC) });
  const d = erc5564Stealth('erc5564-ephemeral-permit');
  const amount = 1_000_000n, fee = 10_000n;
  const steps: Record<string, unknown> = {};
  if (await usdcBalance(d.address) < amount) {
    steps.payment = await send({ to: USDC, data: encodeTransfer(d.address, amount) });
    steps.announce = await send({ to: ANNOUNCER as Hex, data: encodeAnnounce(d.address, d.ephemeralPublicKey, concat([d.viewTag, '0xa9059cbb', USDC, pad(toHex(amount))])) });
  }
  const [name, version] = await Promise.all([
    pub.readContract({ address: USDC, abi: PERMIT_ABI, functionName: 'name' }),
    pub.readContract({ address: USDC, abi: PERMIT_ABI, functionName: 'version' })]);
  const nonce = await pub.readContract({ address: USDC, abi: PERMIT_ABI, functionName: 'nonces', args: [d.address] });
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const signature = await privateKeyToAccount(d.key).signTypedData({
    domain: { name, version, chainId: CHAIN_ID, verifyingContract: USDC }, primaryType: 'Permit',
    types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
    message: { owner: d.address, spender: relayer.address, value: amount, nonce, deadline },
  });
  // What the relayer receives from the wallet, off chain.
  const request = { stealthAddr: d.address, token: USDC, value: amount.toString(), deadline: deadline.toString(), signature, acceptor, fee: fee.toString() };
  const sig = { r: signature.slice(0, 66) as Hex, s: `0x${signature.slice(66, 130)}` as Hex, v: Number(`0x${signature.slice(130)}`) };
  const calls: Hex[] = [
    encodeFn(parseAbi(['function permit(address,address,uint256,uint256,uint8,bytes32,bytes32)']), 'permit', [d.address, relayer.address, amount, deadline, sig.v, sig.r, sig.s]),
    encodeFn(erc20Abi, 'transferFrom', [d.address, acceptor, amount - fee]),
    encodeFn(erc20Abi, 'transferFrom', [d.address, relayer.address, fee]),
  ];
  // Gas for the relayer from the funder: the three calls' estimate at twice the base fee plus a small tip.
  const base = (await pub.getBlock()).baseFeePerGas!, tip = 10_000n, maxFeePerGas = base * 2n + tip;
  const need = 1_000_000n * maxFeePerGas - await pub.getBalance({ address: relayer.address });
  if (need > 0n) steps.relayerGas = await send({ to: relayer.address, value: need });
  const relayed = [];
  for (const data of calls) {
    await guard();
    const hash = await relayerWallet.sendTransaction({ to: USDC, data, chain: sepolia, maxFeePerGas, maxPriorityFeePerGas: tip });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`reverted: ${hash}`);
    relayed.push({ hash, gasUsed: Number(r.gasUsed), effectiveGasPrice: Number(r.effectiveGasPrice) });
  }
  return {
    test: 'permit-self-run-relayer', chainId: CHAIN_ID, stealth: d.address, relayer: relayer.address, steps, relayed,
    gasUsed: relayed.reduce((n, t) => n + t.gasUsed, 0), usdcFee: fee.toString(), received: Object.keys(request).sort(),
  };
}

/** Read-only: the live 4337 transaction replayed one block early, then with the stub paymaster in place of Circle's. */
async function stubComparison() {
  const file = `${OUT}sepolia-4337.json`;
  const live = JSON.parse(readFileSync(file, 'utf8'));
  const tx = await pub.getTransaction({ hash: live.tx });
  const block = tx.blockNumber! - 1n;
  const OP = '(address sender, uint256 nonce, bytes initCode, bytes callData, bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees, bytes paymasterAndData, bytes signature)';
  const EP = parseAbi([`function handleOps(${OP}[] ops, address beneficiary)`, `function getUserOpHash(${OP} op) view returns (bytes32)`]);
  const { args } = decodeFunctionData({ abi: EP, data: tx.input });
  const [ops, beneficiary] = args as unknown as [any[], Hex];
  const op = { ...ops[0], paymasterAndData: concat([PAYMASTER as Hex, ops[0].paymasterAndData.slice(42, 106) as Hex]) };
  const sim = async (data: Hex, extra: any[], authorizationList = tx.authorizationList) => {
    const [result] = await pub.simulateBlocks({ blockNumber: block, blocks: [{ stateOverrides: extra, calls: [{ account: tx.from, to: tx.to!, data, authorizationList } as never] }] });
    const c = result!.calls[0]!;
    if (c.status !== 'success') throw new Error(`simulation failed: ${JSON.stringify((c as any).error)}`);
    return Number(c.gasUsed);
  };
  const stubState = [{ address: PAYMASTER as Hex, code: FAKE_PAYMASTER_CODE },
    { address: entryPoint08Address, stateDiff: [{ slot: mapSlot(PAYMASTER as Hex, 0n), value: pad(toHex(10n ** 24n)) }] }];
  // The UserOperation hash covers paymasterAndData, so the stub variant is re-signed by the stealth key.
  const hash = await pub.readContract({ address: entryPoint08Address, abi: EP, functionName: 'getUserOpHash', args: [op], blockNumber: block,
    stateOverride: [...stubState, { address: op.sender, code: concat(['0xef0100', live.implementation]) }] as never });
  op.signature = await privateKeyToAccount(erc5564Stealth().key).sign({ hash });
  const replay = await sim(tx.input, []);
  const stub = await sim(encodeFunctionData({ abi: EP, functionName: 'handleOps', args: [[op], beneficiary] }), stubState);
  // Circle's paymaster kept, account implementation swapped to the one the simulated table rows use.
  const key = erc5564Stealth().key;
  const swapped = { ...ops[0] };
  const swapHash = await pub.readContract({ address: entryPoint08Address, abi: EP, functionName: 'getUserOpHash', args: [swapped], blockNumber: block,
    stateOverride: [{ address: swapped.sender, code: concat(['0xef0100', SIMPLE_7702]) }] as never });
  swapped.signature = await privateKeyToAccount(key).sign({ hash: swapHash });
  const swapAuth = await privateKeyToAccount(key).signAuthorization({ chainId: CHAIN_ID, nonce: tx.authorizationList![0]!.nonce, address: SIMPLE_7702 as Hex });
  const otherImplementation = await sim(encodeFunctionData({ abi: EP, functionName: 'handleOps', args: [[swapped], beneficiary] }), [], [swapAuth]);
  live.simulated = { block: Number(block), replay, stub, otherImplementation };
  writeFileSync(file, `${JSON.stringify(live, null, 1)}\n`);
  console.log({ live: live.gasUsed, replay, stub, otherImplementation });
}

if (import.meta.main) {
  const which = Bun.argv[2];
  if (which === 'check') await check();
  else if (which === 'stub') await stubComparison();
  else if (which === 'permit') {
    const record = await testPermit();
    writeFileSync(`${OUT}sepolia-permit.json`, `${JSON.stringify(record, null, 1)}\n`);
    console.log('permit', record.relayed.map(t => t.hash).join(' '), 'gasUsed', record.gasUsed);
  }
  else if (which === '4337' && Bun.argv.includes('--dry')) await test4337(true);
  else if (which === 'umbra' && Bun.argv.includes('--dry')) await testUmbra(true);
  else if (which === '4337' || which === '4337-own-eth' || which === '4337-network-fee' || which === 'umbra') {
    const record = (which === 'umbra' ? await testUmbra() : await test4337(false, which === '4337-own-eth', which === '4337-network-fee'))!;
    writeFileSync(`${OUT}sepolia-${which}${process.env.BUNDLER && process.env.BUNDLER !== 'pimlico' ? `-${process.env.BUNDLER}` : ''}${process.env.NO_PAY ? '-probe' : ''}.json`, `${JSON.stringify(record, null, 1)}\n`);
    console.log(which, (record as any).tx ?? (record as any).rejected, 'gasUsed', (record as any).gasUsed);
  } else throw new Error('usage: check | 4337 | umbra');
}
