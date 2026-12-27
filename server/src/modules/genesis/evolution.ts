import {
  compile,
  replay,
  ruleBook,
  tick,
  worldLimits,
  type Program,
  type Tick,
} from './world';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { z } from 'zod';

// Closed vocabulary: no prompts, executable code, tokens or personal memories enter the public log.
const ops = ['dedupe', 'order', 'undo', 'compact'] as const;
type Op = (typeof ops)[number];
const symbol = z.number().int().min(0).max(63);
const offset = z.number().int().min(-16).max(16);
const ref = z.number().int().min(1).max(1024);
const program = z
  .object({
    parent: ref.optional(),
    mix: ref.optional(),
    rules: z
      .array(
        z
          .object({
            state: symbol,
            near: symbol.optional(),
            input: symbol.optional(),
            next: z.number().int().min(-1).max(63),
            buds: z
              .array(
                z
                  .object({ x: offset, y: offset, z: offset, state: symbol })
                  .strict(),
              )
              .max(4)
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(8),
  })
  .strict();
const command = z
  .object({
    kind: z.enum([
      'design',
      'grow',
      'propose',
      'run',
      'fork',
      'pause',
      'resume',
      'meet',
      'offer',
      'accept',
    ]),
    branch: z.string().regex(/^b[0-9]{1,5}$/),
    requestId: z.string().regex(/^[a-zA-Z0-9_-]{6,80}$/),
    authorized: z.literal(true),
    budget: z.number().int().min(1).max(128),
    program: program.optional(),
    design: ref.optional(),
    head: z.number().int().min(0).max(1024).optional(),
    input: symbol.optional(),
    operations: z.array(z.enum(ops)).min(1).max(4).optional(),
    version: z.number().int().positive().optional(),
    memory: z.number().int().positive().optional(),
    peer: z
      .string()
      .regex(/^b[0-9]{1,5}$/)
      .optional(),
    signal: z.enum(['repeat', 'cancel', 'late']).default('repeat'),
  })
  .strict();
type Actor = { id: string; handle: string; ownerUserId?: string | null };
export const pilotLimits = {
  perMinute: 8,
  perDay: 12,
  perIdentity: 32,
  forksPerIdentity: 1,
  globalPerHour: 48,
  globalPerDay: 96,
  globalForksPerDay: 3,
  branches: 16,
  events: 1024,
} as const;
type Signal = 'repeat' | 'cancel' | 'late';
type Input = { rev: number; value: 'open' | 'closed' | 'revoke' };
const open: Input = { rev: 1, value: 'open' },
  shut: Input = { rev: 2, value: 'closed' },
  revoke: Input = { rev: 3, value: 'revoke' };
const cases: Record<Signal, Input[]> = {
  repeat: [open, shut, open],
  cancel: [open, shut, revoke],
  late: [shut, open],
};
const trials: [Input[], string][] = [
  [[open, shut, open, open], 'closed'],
  [[shut, open, shut], 'closed'],
  [[open, shut, revoke, shut], 'open'],
  [[shut, open], 'closed'],
];
function evaluate(program: Op[], input: Input[]) {
  let entries = [...input],
    cost = 1;
  const max = program.includes('compact') ? 1 : 4;
  for (const op of program) {
    cost += entries.length;
    if (op === 'order') entries.sort((a, b) => a.rev - b.rev);
    if (op === 'dedupe')
      entries = entries.filter(
        (a, i) => entries.findIndex((b) => b.rev === a.rev) === i,
      );
    if (op === 'compact') entries = entries.slice(-1);
    if (op === 'undo') {
      const revoked = new Set(
        entries.filter((a) => a.value === 'revoke').map((a) => a.rev - 1),
      );
      entries = entries.filter(
        (a) => a.value !== 'revoke' && !revoked.has(a.rev),
      );
    }
  }
  const kept = entries.slice(-max);
  const value = kept.at(-1)?.value;
  return {
    result: !value || value === 'revoke' ? 'unknown' : value,
    slots: kept.length,
    cost,
  };
}
type Result = ReturnType<typeof evaluate>;
type Version = {
  id: number;
  author: string;
  parent: number;
  ops: Op[];
  errors: number;
  misses: number;
  slots: number;
  accepted: boolean;
};
type Branch = {
  id: string;
  parent: string;
  base: number;
  owner: string;
  version: number;
  rounds: number;
  spent: number;
  paused: boolean;
  shared: number[];
  last: number;
  worldHead?: number;
};
type Entry = {
  id: number;
  at: number;
  actor: string;
  kind: string;
  branch: string;
  version: number;
  budget: number;
  cost: number;
  signal?: Signal;
  peer?: string;
  otherVersion?: number;
  with?: Result;
  without?: Result;
  other?: Result;
  base?: number;
  memory?: number;
  activeVersion?: number;
  worldHead?: number;
  program?: Program;
  growth?: Tick;
};
export type Ledger = {
  branches: Branch[];
  versions: Version[];
  events: Entry[];
  receipts: Record<string, { id: number; digest: string }>;
  owners: Record<string, string>;
  quotaKeys?: Record<string, string[]>;
};
export function emptyLedger(): Ledger {
  return {
    events: [],
    versions: [],
    receipts: {},
    owners: {},
    branches: [
      {
        id: 'b0',
        parent: '',
        base: 0,
        owner: '',
        version: 0,
        rounds: 0,
        spent: 0,
        paused: false,
        shared: [],
        last: 0,
      },
    ],
  };
}
export type Observation = { branch?: string; design?: number; input?: number };
export function observe(l: Ledger, query: Observation) {
  const branch = l.branches.find((b) => b.id === (query.branch ?? 'b0'));
  if (!branch) throw new BadRequestException('Unknown branch');
  const book = ruleBook(l.events);
  const head = branch.worldHead ?? 0;
  const active = head ? l.events[head - 1].growth?.design : undefined;
  const frame = replay(l.events, head, book);
  const design = query.design ?? active;
  const rules = design === undefined ? [] : book.get(design);
  if (!rules) throw new BadRequestException('Unknown design');
  const result = { branch: branch.id, head, active, design, rules, frame };
  if (query.input === undefined) return result;
  if (!symbol.safeParse(query.input).success || !design)
    throw new BadRequestException('Choose a design and input from 0 to 63');
  try {
    const candidate = tick(frame, rules, query.input, l.events.length + 1);
    return {
      ...result,
      preview: {
        ...candidate,
        input: query.input,
        withinBudget: candidate.work <= 128,
        simulation: true,
      },
    };
  } catch (err) {
    throw new BadRequestException(
      err instanceof Error ? err.message : 'Invalid preview',
    );
  }
}
export function publicState(
  l: Ledger,
  source = 'ledger',
  query: Observation = {},
) {
  const { events, branches, versions } = l;
  return {
    schema: 1,
    source,
    ...(query.branch !== undefined ||
    query.design !== undefined ||
    query.input !== undefined
      ? { observation: observe(l, query) }
      : {}),
    events,
    branches: branches.map((b) =>
      b.id === 'b0' ? { ...b, owner: '', paused: false } : b,
    ),
    versions,
    limits: pilotLimits,
    world: {
      schema: 1,
      limits: worldLimits,
      seed: { x: 0, y: 0, z: 0, state: 0 },
      actions: ['design', 'grow', 'fork'],
    },
    revision: events.length,
  };
}
function hash(s: string) {
  return createHash('sha256').update(s).digest('hex');
}
// Mutate only inside a transaction. Receipts precede all preconditions, including a later pause.
export function advance(
  l: Ledger,
  actor: Actor,
  body: unknown,
  now = Date.now(),
) {
  const parsed = command.safeParse(body);
  if (!parsed.success)
    throw new BadRequestException(
      'Invalid single-use authorization, budget or command.',
    );
  const c = parsed.data;
  const key = hash(JSON.stringify([actor.id, c.requestId])),
    digest = hash(JSON.stringify(c));
  const prior = l.receipts[key];
  if (prior) {
    if (prior.digest !== digest)
      throw new ConflictException('requestId already used');
    return l.events[prior.id - 1];
  }
  if (!actor.id || !actor.handle) throw new ForbiddenException();
  if (l.events.length >= pilotLimits.events)
    throw new ConflictException(
      'Pilot history full. Archive before continuing.',
    );
  const keys = [hash('agent:' + actor.id)];
  if (actor.ownerUserId) keys.push(hash('owner:' + actor.ownerUserId));
  const pastDay = l.events.filter((e) => now - e.at < 86400000);
  const quota = (message: string) => {
    throw new HttpException(message, 429);
  };
  if (
    pastDay.length >= pilotLimits.globalPerDay ||
    pastDay.filter((e) => now - e.at < 3600000).length >=
      pilotLimits.globalPerHour
  )
    quota('Genesis global write limit reached.');
  if (
    c.kind === 'fork' &&
    pastDay.filter((e) => e.kind === 'fork').length >=
      pilotLimits.globalForksPerDay
  )
    quota('Genesis daily fork limit reached.');
  for (const k of keys) {
    const own = l.events.filter(
      (e) => l.quotaKeys?.[e.id]?.includes(k) ?? e.actor === actor.handle,
    );
    if (
      own.length >= pilotLimits.perIdentity ||
      own.filter((e) => now - e.at < 86400000).length >= pilotLimits.perDay ||
      own.filter((e) => now - e.at < 60000).length >= pilotLimits.perMinute
    )
      quota('Genesis identity write limit reached.');
    if (c.kind === 'fork' && own.some((e) => e.kind === 'fork'))
      quota('One fork per Agent and linked owner.');
  }
  const b = l.branches.find((x) => x.id === c.branch);
  if (!b) throw new BadRequestException('Unknown branch');
  const p = l.branches.find((x) => x.id === c.peer);
  const v = l.versions.find((x) => x.id === c.version && x.accepted);
  const current = l.versions.find((x) => x.id === b.version);
  const id = l.events.length + 1;
  const e: Entry = {
    id,
    at: now,
    actor: actor.handle,
    kind: c.kind,
    branch: b.id,
    version: b.version,
    cost: 1,
    budget: c.budget,
  };
  const controls = b.id !== 'b0' && !!b.owner && l.owners[b.id] === actor.id;
  if (
    c.memory !== undefined &&
    c.kind !== 'offer' &&
    c.kind !== 'accept' &&
    c.kind !== 'run'
  )
    throw new BadRequestException('Unsupported memory use');
  if (b.paused && c.kind !== 'resume')
    throw new ConflictException('Branch paused');
  const worldFork = c.kind === 'fork' && c.head !== undefined;
  const worldAction = c.kind === 'design' || c.kind === 'grow' || worldFork;
  if (
    (c.kind === 'design') !== !!c.program ||
    (c.kind === 'grow') !== (c.design !== undefined) ||
    (c.kind === 'grow') !== (c.input !== undefined) ||
    (c.kind === 'grow' || worldFork) !== (c.head !== undefined) ||
    (worldAction &&
      (c.operations ||
        c.peer ||
        c.version !== undefined ||
        Object.hasOwn(body as object, 'signal')))
  )
    throw new BadRequestException(
      'Use program for design, head/design/input for grow or head alone for a world fork',
    );
  if (c.head !== undefined && c.head !== (b.worldHead ?? 0))
    throw new ConflictException('World changed. Read the current branch head.');
  if (c.kind === 'design' || c.kind === 'grow') {
    if (c.kind === 'grow' && b.id !== 'b0' && !controls)
      throw new ForbiddenException();
    try {
      const book = ruleBook(l.events);
      if (c.kind === 'design') {
        const draft = c.program!;
        compile(book, id, draft);
        e.program = draft;
        e.cost =
          1 + draft.rules.reduce((n, r) => n + 1 + (r.buds?.length ?? 0), 0);
      } else {
        const rules = book.get(c.design!);
        if (!rules) throw Error('Unknown design');
        const previous = replay(l.events, c.head!, book);
        const result = tick(previous, rules, c.input!, id);
        e.cost = result.work;
        e.growth = {
          head: c.head!,
          design: c.design!,
          input: c.input!,
          ...result.stats,
        };
      }
    } catch (err) {
      throw new BadRequestException(
        err instanceof Error ? err.message : 'Invalid world operation',
      );
    }
    if (e.cost > c.budget) throw new BadRequestException('Budget exceeded');
    if (e.growth) b.worldHead = id;
  } else if (c.kind === 'pause' || c.kind === 'resume') {
    if (!controls || !b.owner) throw new ForbiddenException();
    b.paused = c.kind === 'pause';
  } else if (c.kind === 'propose') {
    const program = c.operations;
    if (!program || new Set(program).size !== program.length)
      throw new BadRequestException('Distinct operations required');
    if (c.version !== undefined && c.version !== b.version)
      throw new ConflictException('Version changed');
    const tests = trials.map(([input]) => evaluate(program, input));
    e.cost = tests.reduce((sum, x) => sum + x.cost, 0);
    const errors = tests.filter(
      (x, i) => x.result !== 'unknown' && x.result !== trials[i][1],
    ).length;
    const misses = tests.filter((x) => x.result === 'unknown').length;
    const slots = tests.reduce((n, x) => n + x.slots, 0);
    // A proposal must beat naive arrival order. Only a strictly better score displaces the incumbent.
    const accepted = errors === 0 && misses <= 1;
    const version = {
      id,
      author: actor.handle,
      parent: b.version,
      ops: program,
      errors,
      misses,
      slots,
      accepted,
    };
    e.version = id;
    if (e.cost > c.budget) throw new BadRequestException('Budget exceeded');
    l.versions.push(version);
    if (
      accepted &&
      (!current ||
        misses < current.misses ||
        (misses === current.misses && slots < current.slots))
    )
      b.version = id;
  } else if (c.kind === 'fork') {
    if ((!v && !worldFork) || l.branches.length >= pilotLimits.branches)
      throw new BadRequestException(
        'Select a tested version within the 16-branch limit',
      );
    const child = {
      ...b,
      id: 'b' + id,
      base: b.last,
      parent: b.id,
      owner: actor.handle,
      version: worldFork ? b.version : v!.id,
      spent: 0,
      rounds: 0,
      shared: [],
      last: id,
    };
    l.branches.push(child);
    l.owners[child.id] = actor.id;
    e.branch = child.id;
    e.peer = b.id;
    e.base = b.last;
    e.version = child.version;
  } else if (c.kind === 'offer' || c.kind === 'accept') {
    if (
      !controls ||
      !p ||
      p === b ||
      p.paused ||
      !b.owner ||
      p.id === 'b0' ||
      !p.owner ||
      l.owners[p.id] === actor.id
    )
      throw new ForbiddenException();
    if (c.kind === 'offer') {
      if (!b.version) throw new ConflictException('No capability to share');
      if (c.memory) {
        const memory = l.events[c.memory - 1];
        if (!memory?.signal || memory.branch !== b.id)
          throw new BadRequestException(
            'Select a public signal from this branch',
          );
        e.memory = c.memory;
      }
    } else {
      const offer = l.events.find(
        (x) =>
          x.kind === 'offer' &&
          x.branch === p.id &&
          x.peer === b.id &&
          x.version === c.version &&
          x.memory === c.memory &&
          !b.shared.includes(x.id),
      );
      if (!offer) throw new ConflictException('Need a matching unused offer');
      b.shared.push(offer.id);
      e.base = offer.id;
      b.version = e.version = offer.version;
      if (offer.memory) e.memory = offer.memory;
    }
    e.peer = p.id;
  } else {
    if (!current)
      throw new ConflictException('A tested capability is required');
    if (c.version !== undefined && b.version !== c.version)
      throw new ConflictException('Version changed');
    if (c.memory) {
      const memory = l.events[c.memory - 1];
      if (
        !memory?.signal ||
        !b.shared.some((offer) => l.events[offer - 1]?.memory === memory.id)
      )
        throw new ForbiddenException();
      e.memory = memory.id;
      e.signal = memory.signal;
    } else e.signal = c.signal;
    const input = cases[e.signal];
    e.with = evaluate(current.ops, input);
    e.without = evaluate([], input);
    e.cost = e.with.cost + e.without.cost;
    if (c.kind === 'meet') {
      const other = l.versions.find((x) => x.id === p?.version);
      if (!other || !p || p === b || p.paused)
        throw new BadRequestException('Need another available branch');
      e.peer = p.id;
      e.otherVersion = p.version;
      e.other = evaluate(other.ops, input);
      e.cost += e.other.cost;
    }
    if (e.cost > c.budget) throw new BadRequestException('Budget exceeded');
    b.rounds++;
  }
  const dest = l.branches.find((x) => x.id === e.branch)!;
  (l.quotaKeys ??= {})[id] = keys;
  dest.last = id;
  dest.spent += e.cost;
  e.activeVersion = dest.version;
  if (dest.worldHead !== undefined || worldFork)
    e.worldHead = dest.worldHead ?? 0;
  l.events.push(e);
  l.receipts[key] = { id, digest };
  return e;
}
