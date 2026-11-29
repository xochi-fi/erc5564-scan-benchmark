export { filter, hex, identity, type LogIdentity } from '../shared/announcer.ts';
export { rpc, scope, type Window } from '../shared/base-windows.ts';

export const origin = "http://127.0.0.1:8784";
export const control = "http://127.0.0.1:8785";
/** Minimum gap between request starts to one public endpoint. */
export const PACING_MS = 270;
export const chainVolumeIdentity = (id: string) => {
  const [block, , tx, index] = id.split(":");
  return [block, index, tx].join(":");
};
