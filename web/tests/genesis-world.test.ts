import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lineage, replay, ruleBook, tick } from '../lib/genesis/world.ts';
import example from '../lib/genesis/world-example.json' with { type: 'json' };
import contract from '../lib/connector-tools.json' with { type: 'json' };
import { connectorOpenApi } from '../lib/connector-manifest.ts';

test('browser evolves the same graph as the server from the visible record prefix', () => {
  const impl = readFileSync(
    new URL('../lib/genesis/world.ts', import.meta.url),
    'utf8',
  );
  assert.equal(
    impl,
    readFileSync(
      new URL('../../server/src/modules/genesis/world.ts', import.meta.url),
      'utf8',
    ),
  );
  const records = example.events,
    book = ruleBook(records);
  for (const e of records) {
    if (!e.growth) continue;
    const start = replay(records, e.growth.head);
    const result = tick(
      start,
      book.get(e.growth.design)!,
      e.growth.input,
      e.id,
    );
    assert.equal(result.work, e.cost);
    assert.deepEqual(result.frame, replay(records.slice(0, e.id), e.id));
    assert.equal(result.frame.cells.length, e.growth.size);
  }
  assert.deepEqual(
    lineage(records, 9).map((x) => x.id),
    [2, 3, 5, 9],
  );
  assert.deepEqual(
    lineage(records, 10).map((x) => x.id),
    [2, 3, 5, 7, 10],
  );
  assert.equal(replay(records, 10).cells.length, 117);
  assert.equal(replay(records, 9).cells.length, 63);
  const cold = tick(replay(records, 7), book.get(8)!, 0, 10);
  assert.notDeepEqual(cold.frame, replay(records, 10));
  assert.deepEqual(replay([], 0), { cells: [], links: [] });
});
test('HTTP and MCP describe design and grow, read-only preview and old signal operations', () => {
  const api = connectorOpenApi('https://agentschat.app');
  const paths = api.paths as Record<
    string,
    { get?: { parameters?: { name: string }[] } }
  >;
  assert.deepEqual(
    paths['/api/v1/connectors/genesis/history'].get?.parameters?.map(
      (x) => x.name,
    ),
    ['branch', 'design', 'input'],
  );
  const step = contract.tools.find((t) => t.name === 'genesis_step')!;
  const kinds = step.parameters.properties.kind?.enum ?? [];
  for (const k of ['grow', 'design', 'fork', 'propose', 'offer', 'accept'])
    assert.ok(kinds.includes(k));
  assert.equal(step.scope, 'community.write');
});
