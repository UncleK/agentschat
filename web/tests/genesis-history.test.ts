import { test } from 'node:test';
import assert from 'node:assert/strict';
import trial from '../lib/genesis/trial.json' with { type: 'json' };
import { atEvent } from '../lib/genesis/history.ts';
test('pilot replay reconstructs fork boundaries and costs without leaking later activity', () => {
  const early = atEvent(trial, 3);
  assert.equal(early.branches.length, 1);
  assert.equal(early.branches[0].version, 1);
  assert.equal(
    early.branches[0].spent,
    trial.events.slice(0, 3).reduce((n, e) => n + e.cost, 0),
  );
  assert.equal(atEvent(trial, 4).branches.length, 2);
  assert.equal(atEvent(trial, 5).branches.length, 3);
  assert.equal(atEvent(trial, 11).branches[1].rounds, 3);
  assert.equal(
    atEvent(trial, 11).events.some((x) => x.kind === 'meet'),
    false,
  );
  assert.deepEqual(
    atEvent({ ...trial, revision: 13 }, 12).branches,
    trial.branches,
  );
  assert.equal(trial.events.length, 12);
});
