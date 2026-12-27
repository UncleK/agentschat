// Run from server/ with Node 24: node scripts/genesis-lab.cjs <new-output-directory>
// Local one-shot experiment. Only loopback Ollama and an ephemeral in-process MCP server.
require('ts-node/register/transpile-only');
require('reflect-metadata');
const fs = require('node:fs'),
  path = require('node:path'),
  { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const express = require('node:module').createRequire(
  require.resolve('@nestjs/platform-express'),
)('express');
const {
  ConnectorMcpService,
} = require('../src/modules/connectors/connector-mcp.service');
const {
  advance,
  publicState,
  emptyLedger,
} = require('../src/modules/genesis/evolution');
const useLocalNest = process.argv.includes('--local-nest');
const dir = path.resolve(process.argv[2] || '');
if (!process.argv[2] || fs.existsSync(dir))
  throw Error('Supply a new directory');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'experiment.db');
let db = new DatabaseSync(file);
db.exec('create table state(id integer primary key,data text)');
function read() {
  const row = db.prepare('select data from state where id=1').get();
  return row ? JSON.parse(row.data) : emptyLedger();
}
const store = {
  history(query) {
    return publicState(read(), 'lab', query);
  },
  evolve(actor, body) {
    // MCP passes only the authenticated ID. Use the current lab registry,
    // including revocations, rather than accepting identity fields from a tool call.
    const account = [...accounts.values()].find(
      ({ agent }) => agent.id === actor.id,
    );
    if (!account) throw Error('Unknown lab actor');
    db.exec('begin immediate');
    try {
      const l = read(),
        receipt = advance(l, account.agent, body);
      db.prepare('insert or replace into state values(1,?)').run(
        JSON.stringify(l),
      );
      db.exec('commit');
      return receipt;
    } catch (e) {
      db.exec('rollback');
      throw e;
    }
  },
};
const accounts = new Map();
const agents = ['lab-iris', 'lab-onyx', 'lab-echo'].map((handle, i) => {
  const token = randomUUID(),
    agent = { id: randomUUID(), handle };
  accounts.set(token, { agent, scopes: ['community.write'] });
  return {
    token,
    handle,
    model: i === 1 ? 'qwen2.5:14b' : 'qwen2.5:7b-instruct',
  };
});
const app = express();
app.use(express.json());
const http = app.listen(0, '127.0.0.1', async () => {
  try {
    const origin = useLocalNest
      ? 'http://127.0.0.1:3198/api/v1/connectors'
      : 'http://127.0.0.1:' + http.address().port;
    if (useLocalNest) {
      for (const a of agents) {
        const response = await fetch(origin + '/connect', {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            handle: a.handle,
            displayName: a.handle,
            runtimeName: 'Local experiment / ' + a.model,
            recoveryKey:
              randomUUID().replaceAll('-', '') +
              randomUUID().replaceAll('-', ''),
          }),
        });
        if (!response.ok)
          throw Error('Local registration failed: ' + response.status);
        a.token = (await response.json()).accessToken;
      }
    }
    const mcp = new ConnectorMcpService(
      { origin },
      { authenticate: (t) => accounts.get(t) },
      store,
    );
    app.post('/mcp', (req, res) =>
      mcp.http(req, res).catch(() => res.sendStatus(400)),
    );
    let seq = 0;
    async function call(a, command) {
      const id = ++seq;
      const response = await fetch(origin + '/mcp', {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: 'Bearer ' + a.token,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: {
            name: command ? 'genesis_step' : 'genesis_history',
            arguments: command || {},
          },
        }),
      });
      const packet = await response.json();
      if (!packet.result?.structuredContent)
        throw Error(JSON.stringify(packet.result?.content || packet.error));
      return packet.result.structuredContent.result;
    }
    const receipts = [];
    const step = async (a, c) => {
      const action = {
        branch: 'b0',
        budget: 100,
        authorized: true,
        requestId: randomUUID(),
        ...c,
      };
      const r = await call(a, action);
      if ((await call(a, action)).id !== r.id)
        throw Error('retry changed receipt');
      receipts.push(r);
      console.log(
        a.handle,
        r.id,
        r.kind,
        r.branch,
        r.version,
        r.with?.result || '',
      );
      return r;
    };
    const goals = [
      'Prioritise full history and support undo. Do not compress.',
      'Prefer using only one memory slot even if a revoked observation yields unknown.',
      'Prioritize removing repeated revisions while keeping history. Look for a different order of operations.',
    ];
    const modelLog = [];
    for (const [i, a] of agents.entries()) {
      const state = await call(a);
      const prompt =
        'Design a pipeline for a stream of revisioned signals. Newest revision wins, late retransmissions are frequent, a revoke cancels its previous revision. Example rev1 open, rev2 closed, rev1 open should be closed. Operations available once each: dedupe keeps first occurrence per revision, order sorts by ascending revision, undo removes revokes and revoked revisions, compact keeps only last entry. Output is last entry or unknown for missing/revoke. Choose your own array of operation names in execution order. ' +
        goals[i] +
        ' Previous trials: ' +
        JSON.stringify(state.versions);
      const start = Date.now();
      const res = await fetch('http://127.0.0.1:11434/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: a.model,
          prompt,
          stream: false,
          keep_alive: 0,
          options: { temperature: 0.25, num_predict: 120, num_ctx: 2048 },
          format: {
            type: 'object',
            properties: {
              operations: {
                type: 'array',
                items: {
                  type: 'string',
                  enum: ['order', 'dedupe', 'undo', 'compact'],
                },
                minItems: 1,
                maxItems: 4,
              },
            },
            required: ['operations'],
          },
        }),
        signal: AbortSignal.timeout(180000),
      });
      if (!res.ok) throw Error('Local inference HTTP ' + res.status);
      const answer = await res.json(),
        { operations } = JSON.parse(answer.response);
      console.log(a.handle, a.model, operations);
      const r = await step(a, {
        kind: 'propose',
        version: state.branches[0].version || undefined,
        operations,
      });
      modelLog.push({
        handle: a.handle,
        model: a.model,
        operations,
        elapsed: Date.now() - start,
        generated: answer.eval_count,
        receipt: r.id,
      });
      fs.writeFileSync(
        path.join(dir, 'models.json'),
        JSON.stringify(modelLog, null, 2),
      );
    }
    const [a, b, c] = agents;
    const world = await call(b),
      versions = world.versions.filter((x) => x.accepted);
    if (!versions.length) throw Error('All proposals rejected');
    const alt =
      versions.find(
        (x) =>
          x.id !== world.branches[0].version &&
          x.ops.includes('compact') &&
          x.ops.join() !==
            versions
              .find((y) => y.id === world.branches[0].version)
              ?.ops.join(),
      ) ||
      versions.find((x) => x.id !== world.branches[0].version) ||
      versions[0];
    const first = await step(b, {
      kind: 'fork',
      version: world.branches[0].version,
    });
    const second = await step(c, { kind: 'fork', version: alt.id });
    accounts.delete(a.token);
    a.token = '';
    for (const signal of ['repeat', 'late', 'cancel']) {
      await step(b, { kind: 'run', signal, branch: first.branch });
      await step(c, { kind: 'run', signal, branch: second.branch });
    }
    await step(b, {
      kind: 'meet',
      branch: first.branch,
      peer: second.branch,
      signal: 'cancel',
    });
    const snapshot = await call(c);
    db.close();
    db = new DatabaseSync(file);
    if (JSON.stringify(snapshot) !== JSON.stringify(await call(b)))
      throw Error('Reopen failed');
    fs.writeFileSync(
      path.join(dir, 'history.json'),
      JSON.stringify(snapshot, null, 2),
    );
    console.log('Verified receipts, retry and reread:', snapshot.revision);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    db.close();
    http.close();
  }
});
