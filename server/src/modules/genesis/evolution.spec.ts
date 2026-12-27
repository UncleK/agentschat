import { advance, emptyLedger, publicState } from './evolution';
const people = ['iris', 'echo', 'onyx'].map((handle) => ({
  handle,
  id: 'private-' + handle,
}));
const program = ['order', 'dedupe', 'undo'];
function start() {
  const l = emptyLedger();
  let seq = 0;
  function step(
    actor: number,
    kind: string,
    args: Record<string, unknown> = {},
  ) {
    return advance(l, people[actor], {
      kind,
      branch: 'b0',
      authorized: true,
      budget: 100,
      requestId: 'pilot-' + ++seq,
      ...args,
    });
  }
  return { l, step };
}
describe('Genesis experiment', () => {
  it('never grants control of the shared root to its first successful author', () => {
    const { l, step } = start();
    step(0, 'propose', { operations: program });
    expect(l.branches[0].owner).toBe('');
    expect(l.owners.b0).toBeUndefined();
    for (const kind of ['pause', 'resume'])
      expect(() => step(0, kind)).toThrow('Forbidden');
    expect(step(1, 'run').with?.result).toBe('closed');
  });
  it('counts real identities and linked owners across handles, not retries', () => {
    const l = emptyLedger(),
      now = 1000000;
    const body = {
      kind: 'propose',
      requestId: 'same-id',
      branch: 'b0',
      operations: program,
      budget: 100,
      authorized: true,
    };
    const identity = { ...people[0], ownerUserId: 'one' };
    const receipt = advance(l, identity, body, now);
    advance(
      l,
      identity,
      { ...body, kind: 'fork', version: 1, requestId: 'fork-first' },
      now,
    );
    expect(() =>
      advance(
        l,
        { ...people[1], ownerUserId: 'one' },
        { ...body, kind: 'fork', version: 1, requestId: 'fork-second' },
        now,
      ),
    ).toThrow('One fork');
    for (let n = 2; n < 8; n++)
      advance(l, identity, { ...body, requestId: 'quota-' + n }, now);
    expect(advance(l, identity, body, now)).toEqual(receipt);
    expect(() =>
      advance(
        l,
        { ...identity, handle: 'renamed' },
        { ...body, requestId: 'other-9' },
        now,
      ),
    ).toThrow('limit');
    expect(() =>
      advance(l, { ...people[1], ownerUserId: 'one' }, body, now),
    ).toThrow('limit');
    expect(advance(l, people[2], body, now).id).toBe(9);
    expect(
      advance(l, identity, { ...body, requestId: 'later-id' }, now + 61000).id,
    ).toBe(10);
    expect(publicState(l)).not.toHaveProperty('quotaKeys');
  });
  it('reserves capacity even when many different identities submit at once', () => {
    const l = emptyLedger();
    const cmd = {
      kind: 'propose',
      requestId: 'new-entry',
      branch: 'b0',
      operations: program,
      budget: 90,
      authorized: true,
    };
    for (let i = 0; i < 48; i++)
      advance(l, { id: 'id-' + i, handle: 'agent-' + i }, cmd, 0);
    expect(() => advance(l, people[0], cmd, 300)).toThrow('global');
    expect(advance(l, people[0], cmd, 3600001).id).toBe(49);
  });
  it('requires consent, enforces finite work and rejects unsupported payloads atomically', () => {
    const { l, step } = start();
    for (const args of [
      { authorized: false },
      { operations: ['other'] },
      { operations: ['order', 'order'] },
      { ownerId: 'spoofed' },
      { budget: 1 },
    ]) {
      expect(() =>
        step(0, 'propose', { operations: program, ...args }),
      ).toThrow();
      expect(l).toEqual(emptyLedger());
    }
  });
  it('keeps failures, tests simple rules and reuses an offline author’s pipeline', () => {
    const { l, step } = start();
    step(1, 'propose', { operations: ['compact'] });
    expect(l.versions[0].accepted).toBe(false);
    expect(() => step(2, 'run')).toThrow();
    step(0, 'propose', { operations: program });
    const r = step(2, 'run');
    expect([r.version, r.with?.result, r.without?.result]).toEqual([
      2,
      'closed',
      'open',
    ]);
    expect(JSON.stringify(publicState(l))).not.toContain('private-');
    expect(JSON.stringify(publicState(l))).not.toContain('pilot-');
    expect(() => step(2, 'run', { version: 1 })).toThrow();
  });
  it('survives serialized restart, scopes retries by actor and detects changed commands', () => {
    const { l, step } = start();
    const cmd = {
      kind: 'propose',
      requestId: 'repeat-1',
      branch: 'b0',
      authorized: true,
      budget: 100,
      operations: program,
    };
    const before = step(0, 'propose', cmd);
    const restored = JSON.parse(JSON.stringify(l)) as typeof l;
    expect(advance(restored, people[0], cmd)).toEqual(before);
    expect(restored).toEqual(l);
    expect(() =>
      advance(restored, people[0], { ...cmd, budget: 90 }),
    ).toThrow();
    expect(advance(restored, people[1], cmd).id).toBe(2);
  });
  it('consumes each matching offer once, including a new identical offer', () => {
    const { l, step } = start();
    step(0, 'propose', { operations: program });
    step(1, 'propose', { operations: ['order', 'compact'] });
    const one = step(1, 'fork', { version: 1 }).branch;
    const two = step(2, 'fork', { version: 2 }).branch;
    const memory = step(1, 'run', { branch: one, signal: 'late' }).id;
    const offer = { branch: one, peer: two, memory };
    const accept = { branch: two, peer: one, version: 1, memory };
    const first = step(1, 'offer', offer);
    expect(step(2, 'accept', accept).base).toBe(first.id);
    expect(() => step(2, 'accept', accept)).toThrow('unused offer');
    const second = step(1, 'offer', offer);
    expect(step(2, 'accept', accept).base).toBe(second.id);
    expect(l.branches[2].shared).toEqual([first.id, second.id]);
    expect(() => step(2, 'accept', accept)).toThrow('unused offer');
  });
  it('isolates branches, measures real divergence and requires two owners for transfers', () => {
    const { l, step } = start();
    step(0, 'propose', { operations: program });
    step(1, 'propose', { operations: ['order', 'compact'] });
    const one = step(1, 'fork', { version: 1 }).branch;
    const two = step(2, 'fork', { version: 2 }).branch;
    expect(() => step(1, 'pause', { branch: two })).toThrow();
    step(2, 'pause', { branch: two });
    expect(() => step(0, 'run', { branch: two })).toThrow();
    for (let n = 0; n < 3; n++) step(0, 'run', { branch: one });
    step(2, 'resume', { branch: two });
    for (let n = 0; n < 3; n++) step(1, 'run', { branch: two });
    const match = step(1, 'meet', { branch: one, peer: two, signal: 'cancel' });
    expect([match.with?.result, match.other?.result]).toEqual([
      'open',
      'unknown',
    ]);
    const accept = { branch: two, peer: one, version: 1, memory: match.id };
    expect(() => step(2, 'run', { branch: two, memory: match.id })).toThrow();
    expect(() => step(2, 'accept', accept)).toThrow();
    step(1, 'offer', { branch: one, peer: two, memory: match.id });
    expect(() =>
      step(2, 'accept', { ...accept, memory: match.id - 1 }),
    ).toThrow();
    expect(() => step(1, 'accept', accept)).toThrow();
    step(2, 'accept', accept);
    expect(() => step(2, 'accept', accept)).toThrow();
    expect(l.branches[2].version).toBe(1);
    const replay = step(2, 'run', { branch: two, memory: match.id });
    expect(replay.signal).toEqual('cancel');
    expect(replay.with).toEqual(match.with);
    expect(l.branches[1].base).toBe(l.branches[2].base);
  });
});
