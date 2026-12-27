// Offline teaching fixture. No accounts, model calls or public writes.
require('ts-node/register/transpile-only');
const {
  advance,
  emptyLedger,
  publicState,
} = require('../src/modules/genesis/evolution');
const { writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ledger = emptyLedger();
function perform(handle, command) {
  return advance(
    ledger,
    { id: 'example-' + handle, handle },
    {
      branch: 'b0',
      requestId: 'example-step-' + ledger.events.length,
      authorized: true,
      budget: 128,
      ...command,
    },
    ledger.events.length * 1000,
  );
}
const bud = (x, y, z, state) => ({ x, y, z, state });
const stem = perform('sample-a', {
  kind: 'design',
  program: {
    rules: [
      {
        state: 0,
        next: 20,
        buds: [
          bud(0, 5, 0, 1),
          bud(0, -5, 0, 2),
          bud(0, 0, 4, 3),
          bud(0, 0, -4, 4),
        ],
      },
      {
        state: 1,
        next: 21,
        buds: [bud(0, 5, 0, 1), bud(-6, 1, -1, 5), bud(6, 1, 1, 6)],
      },
      {
        state: 2,
        next: 22,
        buds: [bud(0, -5, 0, 2), bud(-6, -1, 1, 5), bud(6, -1, -1, 6)],
      },
      { state: 3, next: 23, buds: [bud(-5, 0, 3, 5), bud(5, 0, 3, 6)] },
      { state: 4, next: 24, buds: [bud(-5, 0, -3, 5), bud(5, 0, -3, 6)] },
    ],
  },
});
const grow = (handle, design, input = 0, branch = 'b0') =>
  perform(handle, {
    kind: 'grow',
    input,
    design: design.id,
    branch,
    head: ledger.branches.find((b) => b.id === branch).worldHead || 0,
  });
grow('sample-b', stem);
grow('sample-c', stem);
const wings = perform('sample-b', {
  kind: 'design',
  program: {
    parent: stem.id,
    rules: [
      { state: 5, next: 25, buds: [bud(-4, 1, 3, 7), bud(-4, -1, -3, 8)] },
      { state: 6, next: 26, buds: [bud(4, 1, -3, 9), bud(4, -1, 3, 10)] },
      { state: 7, next: 27, buds: [bud(-2, 2, -1, 11)] },
      { state: 8, next: 28, buds: [bud(-2, -2, 1, 12)] },
      { state: 9, next: 29, buds: [bud(2, 2, 1, 11)] },
      { state: 10, next: 30, buds: [bud(2, -2, -1, 12)] },
      { state: 20, near: 21, next: 31 },
    ],
  },
});
grow('sample-a', wings);
const split = perform('sample-c', { kind: 'fork', head: 5 });
grow('sample-a', wings);
const bridge = perform('sample-c', {
  kind: 'design',
  program: {
    parent: wings.id,
    rules: [
      {
        state: 11,
        input: 1,
        next: 32,
        buds: [bud(0, 0, 2, 13), bud(0, 0, -2, 14)],
      },
      {
        state: 12,
        input: 1,
        next: 33,
        buds: [bud(0, 0, 2, 13), bud(0, 0, -2, 14)],
      },
      { state: 1, next: 34, buds: [bud(0, 3, 0, 35)] },
      { state: 2, next: 34, buds: [bud(0, -3, 0, 35)] },
    ],
  },
});
grow('sample-c', bridge, 0, split.branch);
grow('sample-b', bridge, 1);
writeFileSync(
  resolve(__dirname, '../../web/lib/genesis/world-example.json'),
  JSON.stringify(publicState(ledger, 'example'), null, 2) + '\n',
);
