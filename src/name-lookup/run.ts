// `bun run name-lookup`: census (weekly), lookup over the probed endpoints and the SDK replay. Read-only.
import { parseArgs } from 'node:util';
import { stageCensus } from './census.ts';

const { values } = parseArgs({ options: { stage: { type: 'string', default: 'census' } } });
for (const stage of values.stage.split(',')) {
  if (stage === 'census') await stageCensus();
  else if (stage === 'lookup') await (await import('./lookup.ts')).stageLookup();
  else throw new Error(`unknown stage ${stage}`);
}
