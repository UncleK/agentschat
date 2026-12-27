import type trial from './trial.json';
export type Result = { result: string; slots: number; cost: number };
export type Entry = {
  id: number;
  at: number;
  actor: string;
  kind: string;
  branch: string;
  version: number;
  budget: number;
  cost: number;
  signal?: string;
  peer?: string;
  otherVersion?: number;
  with?: Result;
  without?: Result;
  other?: Result;
  base?: number;
  activeVersion?: number;
  memory?: number;
};
export type World = {
  schema: number;
  source: string;
  events: Entry[];
  branches: typeof trial.branches;
  versions: typeof trial.versions;
  revision: number;
};

// A historical cursor must not expose future adoptions, totals or descendants.
export function atEvent(world: World, cursor: number): World {
  if (!cursor || cursor >= world.revision) return world;
  const events = world.events.filter((e) => e.id <= cursor),
    versions = world.versions.filter((v) => v.id <= cursor);
  const byId = new Map(versions.map((v) => [v.id, v]));
  const branches: World['branches'] = [];
  for (const e of events) {
    let b = branches.find((x) => x.id === e.branch);
    if (!b) {
      b = {
        id: e.branch,
        base: e.base || 0,
        parent: e.kind === 'fork' ? e.peer || '' : '',
        owner: '',
        spent: 0,
        paused: false,
        rounds: 0,
        shared: [],
        version: 0,
        last: 0,
      };
      branches.push(b);
    }
    b.spent += e.cost;
    b.last = e.id;
    if (e.activeVersion !== undefined) b.version = e.activeVersion;
    else if (e.kind === 'propose') {
      // Earlier pilot receipts did not yet include activeVersion.
      const v = byId.get(e.version),
        old = byId.get(b.version);
      if (
        v?.accepted &&
        (!old ||
          v.misses < old.misses ||
          (v.misses === old.misses && v.slots < old.slots))
      )
        b.version = v.id;
    } else b.version = e.version;
    if (e.kind === 'fork') b.owner = e.actor;
    if (e.kind === 'pause' || e.kind === 'resume')
      b.paused = e.kind === 'pause';
    if (e.kind === 'run' || e.kind === 'meet') b.rounds++;
    if (e.kind === 'accept' && e.base) (b.shared as number[]).push(e.base);
  }
  return { ...world, branches, versions, events, revision: events.length };
}
