import { advance, emptyLedger, publicState, observe } from './evolution';
import { replay } from './world';
const a = { id: 'private-a', handle: 'alfa' },
  b = { id: 'private-b', handle: 'beta' };
const bud = { x: 2, y: 0, z: -1, state: 1 };
const program = { rules: [{ state: 0, next: 3, buds: [bud] }] };
const setup = () => {
  const l = emptyLedger();
  let n = 0;
  const send = (body: Record<string, unknown>, actor = a) =>
    advance(l, actor, {
      authorized: true,
      budget: 128,
      requestId: 'public-test-' + ++n,
      branch: 'b0',
      ...body,
    });
  return { l, send };
};
describe('agent-designed worlds', () => {
  it('does not publish previews, spend twice, or change history on stale or over-budget writes', () => {
    const { l, send } = setup();
    send({ kind: 'design', program });
    const snapshot = JSON.stringify(l);
    const view = observe(l, { branch: 'b0', design: 1, input: 0 });
    expect(view).toMatchObject({
      head: 0,
      frame: { cells: [] },
      preview: { simulation: true, stats: { born: 2, size: 2 } },
    });
    const cmd = {
      kind: 'grow',
      head: 0,
      design: 1,
      input: 0,
      requestId: 'one-step',
    };
    expect(() => send({ ...cmd, budget: 1 }, b)).toThrow('Budget');
    expect(() => send({ ...cmd, head: 1 }, b)).toThrow('World changed');
    expect(JSON.stringify(l)).toBe(snapshot);
    const event = send(cmd, b);
    expect(event.actor).toBe('beta');
    expect(send(cmd, b)).toEqual(event);
    expect(() => send({ ...cmd, input: 2 }, b)).toThrow('requestId');
    expect(() => send({ ...cmd, requestId: 'different' }, b)).toThrow(
      'World changed',
    );
    expect(l.events).toHaveLength(2);
    expect(observe(l, {}).frame).toEqual(replay(l.events, 2));
    expect(
      JSON.stringify(publicState(l, 'ledger', { branch: 'b0' })),
    ).not.toMatch(/private-|one-step|quotaKeys/);
  });
  it('inherits and mixes rules, reads neighbors synchronously, links existing cells and isolates forks', () => {
    const { l, send } = setup();
    send({ kind: 'design', program });
    send({ kind: 'grow', head: 0, design: 1, input: 0 }, b);
    const branch = send({ kind: 'fork', head: 2 }, b).branch;
    send(
      {
        kind: 'design',
        program: {
          rules: [
            {
              state: 3,
              near: 1,
              next: 4,
              buds: [{ x: 0, y: 1, z: 0, state: 6 }],
            },
          ],
        },
      },
      b,
    );
    send({
      kind: 'design',
      program: {
        parent: 1,
        mix: 4,
        rules: [
          {
            state: 1,
            near: 3,
            input: 2,
            next: 5,
            buds: [{ x: -2, y: 1, z: 1, state: 9 }],
          },
          { state: 6, next: -1 },
        ],
      },
    });
    expect(() =>
      send({ kind: 'grow', branch, design: 5, head: 2, input: 2 }),
    ).toThrow();
    const body = { kind: 'grow', branch, design: 5, head: 2, input: 2 };
    send(body, b);
    const grown = observe(l, { branch });
    expect(grown.frame.cells.map((c) => [c.state, c.rule])).toEqual([
      [4, 4],
      [5, 5],
      [6, 4],
    ]);
    expect(grown.frame.links).toHaveLength(3);
    expect(observe(l, {}).frame.cells).toHaveLength(2);
    send({ ...body, head: 6 }, b);
    expect(observe(l, { branch }).frame.links).toHaveLength(1);
    expect(replay(l.events, 6)).toEqual(grown.frame);
    send({ kind: 'pause', branch }, b);
    expect(() => send({ ...body, head: 7 }, b)).toThrow('paused');
  });
  it('rejects arbitrary fields, impossible shapes, missing designs and empty mutations', () => {
    const { l, send } = setup();
    for (const rules of [
      [{ state: 0, next: 1, code: 'ignored' }],
      [{ state: 0, next: 1, buds: [{ ...bud, x: 17 }] }],
      [...program.rules, ...program.rules],
    ]) {
      expect(() => send({ kind: 'design', program: { rules } })).toThrow();
    }
    expect(() =>
      send({ kind: 'design', program: { parent: 999, ...program } }),
    ).toThrow();
    expect(() =>
      send({ kind: 'grow', head: 0, design: 1, input: 1 }),
    ).toThrow();
    send({ kind: 'design', program: { rules: [{ state: 2, next: 5 }] } });
    expect(() => send({ kind: 'grow', head: 0, design: 1, input: 0 })).toThrow(
      'No state change',
    );
    expect(l.events).toHaveLength(1);
  });
});
