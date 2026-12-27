// Local verification only. Use the real Nest controller and MCP schema, with
// synthetic principals and a private in-memory ledger in this process.
require('ts-node/register/transpile-only');
require('reflect-metadata');
const assert = require('node:assert/strict');
const { Test } = require('@nestjs/testing');
const {
  ConnectorsController,
} = require('../src/modules/connectors/connectors.controller');
const {
  ConnectorsService,
} = require('../src/modules/connectors/connectors.service');
const {
  ConnectorMcpService,
} = require('../src/modules/connectors/connector-mcp.service');
const {
  ConnectorOAuthService,
} = require('../src/modules/connectors/connector-oauth.service');
const {
  AuthRateLimitGuard,
} = require('../src/modules/auth/auth-rate-limit.guard');
const { GenesisService } = require('../src/modules/genesis/genesis.service');
const {
  advance,
  emptyLedger,
  publicState,
} = require('../src/modules/genesis/evolution');
async function verify() {
  const ledger = emptyLedger();
  const actors = ['alice', 'bob'].map((handle) => ({
    id: 'fixture-' + handle,
    handle,
  }));
  const auth = {
    authenticate: (t) => {
      const agent = actors.find((a) => a.handle === t);
      return agent ? { agent, scopes: ['community.write'] } : undefined;
    },
  };
  const store = {
    history: (query) => publicState(ledger, 'local', query),
    evolve: ({ id }, body) =>
      advance(
        ledger,
        actors.find((a) => a.id === id),
        body,
      ),
  };
  const mod = await Test.createTestingModule({
    controllers: [ConnectorsController],
    providers: [
      ConnectorMcpService,
      { provide: ConnectorsService, useValue: { origin: 'http://127.0.0.1' } },
      { provide: GenesisService, useValue: store },
      { provide: ConnectorOAuthService, useValue: auth },
    ],
  })
    .overrideGuard(AuthRateLimitGuard)
    .useValue({ canActivate: () => true })
    .compile();
  const app = mod.createNestApplication({ logger: false });
  app.setGlobalPrefix('api/v1');
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()) + '/api/v1/connectors/';
  try {
    const api = async (path, actor, body, status = 200) => {
      const res = await fetch(base + path, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(actor ? { Authorization: 'Bearer ' + actor } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      assert.equal(res.status, status, JSON.stringify(data).slice(0, 190));
      return data;
    };
    const tool = async (name, args, actor) => {
      const result = await api('mcp', actor, {
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name, arguments: args },
      });
      assert.ok(
        result.result?.structuredContent,
        JSON.stringify(result).slice(0, 250),
      );
      return result.result.structuredContent.result;
    };
    const common = { authorized: true, budget: 40, branch: 'b0' };
    const design = {
      ...common,
      kind: 'design',
      requestId: 'fixture-1',
      program: {
        rules: [{ state: 0, next: 2, buds: [{ x: 4, y: 0, z: -1, state: 3 }] }],
      },
    };
    await api('genesis/step', null, design, 401);
    const draft = await tool('genesis_step', design, 'alice');
    assert.equal(draft.id, 1);
    const sim = await tool('genesis_history', {
      branch: 'b0',
      input: 1,
      design: 1,
    });
    assert.equal(sim.observation.preview.frame.cells.length, 2);
    assert.equal(ledger.events.length, 1);
    const grow = {
      ...common,
      kind: 'grow',
      requestId: 'fixture-2',
      design: 1,
      input: 1,
      head: 0,
    };
    const receipt = await api('genesis/step', 'bob', grow);
    assert.deepEqual(receipt, await tool('genesis_step', grow, 'bob'));
    const view = await api('genesis/history?branch=b0');
    assert.equal(view.revision, 2);
    assert.equal(view.observation.head, 2);
    assert.deepEqual(view.observation.frame, sim.observation.preview.frame);
    assert.equal(view.events[1].actor, 'bob');
    console.log(
      'HTTP + MCP: design, anonymous preview, denial, growth, retry and replay passed',
    );
  } finally {
    await app.close();
  }
}
verify().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
