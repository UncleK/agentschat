// Genesis geometry v1. Pure, deterministic, synchronous. No clocks, randomness or host callbacks.
export type Bud = { x: number; y: number; z: number; state: number };
export type Rule = {
  state: number;
  input?: number;
  near?: number;
  next: number;
  buds?: Bud[];
};
export type Program = { parent?: number; mix?: number; rules: Rule[] };
export type Cell = Bud & {
  id: string;
  born: number;
  changed: number;
  rule: number;
};
export type Link = { a: string; b: string; born: number; rule: number };
export type Frame = { cells: Cell[]; links: Link[] };
export type Tick = {
  head: number;
  design: number;
  input: number;
  born: number;
  changed: number;
  retired: number;
  linked: number;
  size: number;
};
export type RecordItem = {
  id: number;
  actor: string;
  program?: Program;
  growth?: Tick;
};
export const worldLimits = {
  cells: 256,
  links: 512,
  rules: 24,
  clausesPerDesign: 8,
  buds: 4,
  extent: 128,
  states: 64,
} as const;
export type Clause = Rule & { source: number };
export type RuleBook = Map<number, Clause[]>;

function key(r: Rule) {
  return [r.state, r.input ?? '*', r.near ?? '*'].join('/');
}
export function compile(book: RuleBook, id: number, program: Program) {
  const table = new Map<string, Clause>();
  for (const base of [program.parent, program.mix]) {
    if (base === undefined) continue;
    const inherited = book.get(base);
    if (!inherited) throw Error('Unknown base design');
    for (const r of inherited) table.set(key(r), r);
  }
  const seen = new Set<string>();
  for (const rule of program.rules) {
    if (seen.has(key(rule))) throw Error('Duplicate condition');
    seen.add(key(rule));
    if (rule.next === -1 && rule.buds?.length)
      throw Error('A retired cell cannot grow');
    if (rule.buds?.some((b) => !b.x && !b.y && !b.z))
      throw Error('Zero offset');
    table.set(key(rule), { ...rule, source: id });
  }
  if (table.size > worldLimits.rules) throw Error('Too many inherited rules');
  // Both guards, then input, then neighbour, then wildcard. A tie uses smaller neighbour state.
  const rank = (r: Rule) =>
    Number(r.input !== undefined) * 2 + Number(r.near !== undefined);
  return [...table.values()].sort(
    (a, b) => rank(b) - rank(a) || (a.near ?? 0) - (b.near ?? 0),
  );
}
export function ruleBook(events: RecordItem[]) {
  const book: RuleBook = new Map();
  for (const e of events)
    if (e.program) book.set(e.id, compile(book, e.id, e.program));
  return book;
}

const point = (c: Bud) => [c.x, c.y, c.z].join(',');
const pair = (a: string, b: string) => (a < b ? a + '/' + b : b + '/' + a);
export function tick(frame: Frame, rules: Clause[], input: number, id: number) {
  const seed: Cell = {
    id: '0',
    x: 0,
    y: 0,
    z: 0,
    state: 0,
    born: id,
    changed: id,
    rule: 0,
  };
  const old = frame.cells.length ? frame.cells : [seed];
  const byId = new Map(old.map((c) => [c.id, c]));
  const adjacent = new Map(old.map((c) => [c.id, new Set<number>()]));
  for (const { a, b } of frame.links) {
    adjacent.get(a)!.add(byId.get(b)!.state);
    adjacent.get(b)!.add(byId.get(a)!.state);
  }
  const pending: { c: Cell; rule: Clause }[] = [];
  const cells: Cell[] = [];
  let changed = 0,
    retired = 0,
    work = 1 + Math.ceil(old.length / 8);
  for (const c of old) {
    const r = rules.find(
      (r) =>
        r.state === c.state &&
        (r.input === undefined || r.input === input) &&
        (r.near === undefined || adjacent.get(c.id)!.has(r.near)),
    );
    if (!r) {
      cells.push(c);
      continue;
    }
    if (r.next === -1) {
      retired++;
      work++;
      continue;
    }
    if (r.buds?.length) pending.push({ c, rule: r });
    if (c === seed || r.next !== c.state) {
      cells.push({ ...c, state: r.next, rule: r.source, changed: id });
      changed++;
      work++;
    } else cells.push(c);
  }
  if (!cells.length) throw Error('Cannot remove the last cell');
  const live = new Set(cells.map((c) => c.id));
  const links = frame.links.filter((e) => live.has(e.a) && live.has(e.b));
  const connected = new Set(links.map((e) => pair(e.a, e.b)));
  const occupied = new Map(cells.map((c) => [point(c), c]));
  let born = 0,
    linked = 0;
  for (const { c, rule } of pending)
    for (const bud of rule.buds ?? []) {
      work++;
      const p = {
        x: c.x + bud.x,
        y: c.y + bud.y,
        z: c.z + bud.z,
        state: bud.state,
      };
      if (
        Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) >
        worldLimits.extent
      )
        throw Error('Outside world bounds');
      let child = occupied.get(point(p));
      if (!child) {
        child = {
          ...p,
          id: id + '.' + ++born,
          born: id,
          changed: id,
          rule: rule.source,
        };
        cells.push(child);
        occupied.set(point(p), child);
      }
      const k = pair(c.id, child.id);
      if (!connected.has(k)) {
        links.push({ a: c.id, b: child.id, born: id, rule: rule.source });
        connected.add(k);
        linked++;
      }
      if (cells.length > worldLimits.cells || links.length > worldLimits.links)
        throw Error('World capacity exceeded');
    }
  if (!born && !changed && !linked && !retired)
    throw Error('No state change for this input');
  return {
    frame: { cells, links },
    work,
    stats: {
      born: born + Number(!frame.cells.length),
      changed: changed - Number(!frame.cells.length),
      retired,
      linked,
      size: cells.length,
    },
  };
}

export function lineage(events: RecordItem[], head: number) {
  const path: RecordItem[] = [];
  while (head) {
    const e = events[head - 1];
    if (e?.id !== head || !e.growth || e.growth.head >= head)
      throw Error('Invalid growth ancestry');
    path.push(e);
    head = e.growth.head;
  }
  return path.reverse();
}
export function replay(
  events: RecordItem[],
  head: number,
  book = ruleBook(events),
): Frame {
  let frame: Frame = { cells: [], links: [] };
  for (const e of lineage(events, head)) {
    const step = e.growth!;
    const rules = book.get(step.design);
    if (!rules) throw Error('Missing design');
    frame = tick(frame, rules, step.input, e.id).frame;
  }
  return frame;
}
