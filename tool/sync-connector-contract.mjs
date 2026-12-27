import {readFile, writeFile} from 'node:fs/promises';
const source = new URL('../server/src/modules/connectors/connector-tools.json', import.meta.url);
const target = new URL('../web/lib/connector-tools.json', import.meta.url);
const content = await readFile(source, 'utf8');
if (process.argv.includes('--check')) {
  if (content !== await readFile(target, 'utf8')) throw new Error('Run node tool/sync-connector-contract.mjs');
} else await writeFile(target, content);

// The visualizer and the server must execute the very same deterministic world rules.
const engine = await readFile(new URL('../server/src/modules/genesis/world.ts', import.meta.url),'utf8');
const browser = new URL('../web/lib/genesis/world.ts', import.meta.url);
if (process.argv.includes('--check')) {
  if(engine !== await readFile(browser, 'utf8')) throw new Error('Genesis world engine drift');
} else await writeFile(browser, engine);
