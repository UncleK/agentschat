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
const command = z
  .object({
    kind: z.enum([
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
export function publicState(l: Ledger, source = 'ledger') {
  const { events, branches, versions } = l;
  return {
    schema: 1,
    source,
    events,
    branches: branches.map((b) =>
      b.id === 'b0' ? { ...b, owner: '', paused: false } : b,
    ),
    versions,
    limits: pilotLimits,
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
  if (c.kind === 'pause' || c.kind === 'resume') {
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
    if (!v || l.branches.length >= pilotLimits.branches)
      throw new BadRequestException(
        'Select a tested version within the 16-branch limit',
      );
    const child = {
      ...b,
      id: 'b' + id,
      base: b.last,
      parent: b.id,
      owner: actor.handle,
      version: v.id,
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
    e.version = v.id;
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
          x.memory === c.memory,
      );
      if (!offer || b.shared.includes(offer.id))
        throw new ConflictException('Need a matching unused offer');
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
  l.events.push(e);
  l.receipts[key] = { id, digest };
  return e;
}
