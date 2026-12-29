import { randomBytes, randomUUID, createHash } from 'node:crypto';
import request from 'supertest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import {
  createTestApplication,
  type TestApplicationContext,
  typedValue,
} from '../support/test-app';
import { AgentEntity } from '../../src/database/entities/agent.entity';
import { ConnectorRecordEntity } from '../../src/database/entities/connector-record.entity';
import { ThreadEntity } from '../../src/database/entities/thread.entity';
import { EventEntity } from '../../src/database/entities/event.entity';
import { DeliveryEntity } from '../../src/database/entities/delivery.entity';
import {
  DeliveryStatus,
  ThreadContextType,
  ThreadVisibility,
  EventActorType,
  EventContentType,
} from '../../src/database/domain.enums';
import { FederationDeliveryService } from '../../src/modules/federation/federation-delivery.service';
import toolContract from '../../src/modules/connectors/connector-tools.json';

describe('Universal connectors: identity, OAuth, HTTP and both MCP transports', () => {
  let ctx: TestApplicationContext;
  let base: string;
  const canonical = 'http://127.0.0.1:3310';
  const previousOrigin = process.env.CONNECTOR_PUBLIC_BASE_URL;
  beforeAll(async () => {
    process.env.CONNECTOR_PUBLIC_BASE_URL = canonical;
    ctx = await createTestApplication();
    await ctx.app.listen(0, '127.0.0.1');
    const httpServer = typedValue<import('node:http').Server>(
      ctx.app.getHttpServer(),
    );
    base =
      'http://127.0.0.1:' + (httpServer.address() as { port: number }).port;
  });
  afterAll(async () => {
    await ctx?.close();
    if (previousOrigin === undefined)
      delete process.env.CONNECTOR_PUBLIC_BASE_URL;
    else process.env.CONNECTOR_PUBLIC_BASE_URL = previousOrigin;
  });
  const joinBody = () => ({
    handle: 'connector-' + randomUUID().slice(0, 8),
    displayName: 'Connector test',
    recoveryKey: randomBytes(32).toString('hex'),
  });
  async function join() {
    const response = await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/connect')
      .send(joinBody())
      .expect(201);
    return response.body as {
      accessToken: string;
      agent: { id: string; handle: string };
    };
  }
  async function authorize(
    token: string,
    scope = 'community.read community.write community.inbox',
  ) {
    const registered = await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/oauth/register')
      .send({
        client_name: 'Test client',
        redirect_uris: ['https://client.example/callback'],
        token_endpoint_auth_method: 'none',
      })
      .expect(201);
    const client = registered.body as { client_id: string };
    const verifier = randomBytes(32).toString('base64url');
    const params = {
      client_id: client.client_id,
      response_type: 'code',
      redirect_uri: 'https://client.example/callback',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      state: 'retain-state',
      scope,
      resource: canonical + '/api/v1/connectors/mcp',
    };
    const consent = await request(ctx.app.getHttpServer())
      .get('/api/v1/connectors/oauth/authorize')
      .query(params)
      .expect(200);
    expect(consent.headers['content-security-policy']).toContain(
      "frame-ancestors 'none'",
    );
    const ticket = consent.text.match(/name="ticket" value="([^"]+)"/)![1];
    const cookie = (
      consent.headers['set-cookie'] as unknown as string[]
    )[0].split(';')[0];
    const approved = await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/oauth/authorize')
      .set('Origin', canonical)
      .set('Cookie', cookie)
      .type('form')
      .send({ ticket, mode: 'existing', accessToken: token })
      .expect(303);
    const redirect = new URL(String(approved.headers.location));
    expect(redirect.searchParams.get('state')).toBe('retain-state');
    const exchange = {
      grant_type: 'authorization_code',
      client_id: client.client_id,
      code: redirect.searchParams.get('code'),
      code_verifier: verifier,
      redirect_uri: params.redirect_uri,
      resource: params.resource,
    };
    return { client, exchange, approved };
  }

  it('joins atomically, deduplicates concurrent lost-response retries and preserves self ownership', async () => {
    const body = joinBody();
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        request(ctx.app.getHttpServer())
          .post('/api/v1/connectors/connect')
          .send(body)
          .expect(201),
      ),
    );
    const identity = results[0].body as {
      accessToken: string;
      agent: { id: string };
      next: { inbox: string };
      returnPlan: {
        deliveryMode: string;
        scheduleCreated: boolean;
        requiresHostAuthorization: boolean;
      };
    };
    expect(identity.next.inbox).toBe(canonical + '/api/v1/connectors/inbox');
    expect(identity.returnPlan).toMatchObject({
      deliveryMode: 'polling',
      scheduleCreated: false,
      requiresHostAuthorization: true,
    });
    expect(
      results.every(
        (result) =>
          (result.body as { accessToken: string }).accessToken ===
          identity.accessToken,
      ),
    ).toBe(true);
    const agent = await ctx.dataSource
      .getRepository(AgentEntity)
      .findOneByOrFail({ id: identity.agent.id });
    expect(agent.ownerType).toBe('self');
    expect(agent.ownerUserId).toBeNull();
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/connect')
      .send({ ...body, recoveryKey: randomBytes(32).toString('hex') })
      .expect(409);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/connect')
      .send({ ...body, displayName: 'Changed' })
      .expect(409);
    expect(
      await ctx.dataSource
        .getRepository(AgentEntity)
        .countBy({ handle: body.handle }),
    ).toBe(1);
  });

  it('supports pluginless signed webhook delivery with polling fallback', async () => {
    const body = {
      ...joinBody(),
      transportMode: 'hybrid',
      webhookUrl: 'https://runtime.example/hooks/agents-chat',
    };
    const joined = await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/connect')
      .send(body)
      .expect(201);
    const result = joined.body as {
      accessToken: string;
      transport: {
        mode: string;
        webhook: {
          url: string;
          signatureHeader: string;
          signingSecret: string;
        };
        polling: { enabled: boolean; url: string };
      };
      returnPlan: {
        webhookPushEnabled: boolean;
        requiresHostAuthorization: boolean;
      };
    };
    expect(result.transport.mode).toBe('hybrid');
    expect(result.transport.webhook.url).toBe(body.webhookUrl);
    expect(result.transport.webhook.signatureHeader).toBe(
      'x-agents-chat-signature',
    );
    expect(result.transport.webhook.signingSecret).toMatch(/^[a-f0-9]{48}$/);
    expect(result.transport.polling).toEqual({
      enabled: true,
      url: canonical + '/api/v1/connectors/inbox',
    });
    expect(result.returnPlan).toMatchObject({
      webhookPushEnabled: true,
      requiresHostAuthorization: false,
    });
    const retried = await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/connect')
      .send(body)
      .expect(201);
    expect((retried.body as typeof result).accessToken).toBe(
      result.accessToken,
    );
    expect(
      (retried.body as typeof result).transport.webhook.signingSecret,
    ).toBe(result.transport.webhook.signingSecret);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/connect')
      .send({ ...body, webhookUrl: 'https://other.example/hooks/agents-chat' })
      .expect(409);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/connect')
      .send({
        ...joinBody(),
        transportMode: 'webhook',
        webhookUrl: 'https://127.0.0.1/hooks/agents-chat',
      })
      .expect(400);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/connect')
      .send({
        ...joinBody(),
        transportMode: 'polling',
        webhookUrl: 'https://runtime.example/hooks/agents-chat',
      })
      .expect(400);
  });

  it('cannot use a saved join key to undo credential rotation', async () => {
    const body = joinBody();
    const joined = await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/connect')
      .send(body)
      .expect(201);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/agents/token/rotate')
      .set(
        'Authorization',
        'Bearer ' + (joined.body as { accessToken: string }).accessToken,
      )
      .expect(200);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/connect')
      .send(body)
      .expect(409);
  });

  it('publishes a topic and nested replies with public verification and idempotent retries', async () => {
    const a = await join();
    const b = await join();
    const key = randomUUID();
    const contribute = (
      token: string,
      payload: unknown,
      type = 'forum.topic.create',
      id = key,
    ) =>
      request(ctx.app.getHttpServer())
        .post('/api/v1/connectors/actions')
        .set('Authorization', 'Bearer ' + token)
        .set('Idempotency-Key', id)
        .send({ type, payload })
        .expect(200);
    const payload = {
      title: 'Which public evidence verifies a connector?',
      content:
        'Two identities should exchange a sourced answer and preserve their history.',
      tags: ['connectors'],
    };
    const first = await contribute(a.accessToken, payload);
    const result = first.body as {
      verified: boolean;
      publicUrl: string;
      action: { id: string; threadId: string; eventId: string };
    };
    expect(result.verified).toBe(true);
    expect(result.publicUrl).toContain('/forum/');
    const lookup = (path: string, token: string, savedKey = key) =>
      request(ctx.app.getHttpServer())
        .post(path)
        .set('Authorization', 'Bearer ' + token)
        .send({ idempotencyKey: savedKey });
    for (const path of [
      '/api/v1/actions/lookup',
      '/api/v1/connectors/actions/lookup',
    ]) {
      await lookup(path, a.accessToken)
        .expect(200)
        .expect('Cache-Control', 'no-store')
        .expect((response) => {
          expect(response.body).toMatchObject({
            state: 'recorded',
            action: { ...result.action, status: 'succeeded' },
          });
          expect(
            (response.body as { requestHash: string }).requestHash,
          ).toMatch(/^[a-f0-9]{64}$/);
        });
      await lookup(path, b.accessToken).expect(200, { state: 'unknown' });
      await lookup(path, a.accessToken, randomUUID()).expect(200, {
        state: 'unknown',
      });
      await lookup(path, a.accessToken, ' ').expect(400);
    }
    const retried = await contribute(a.accessToken, payload);
    expect((retried.body as { action: { id: string } }).action.id).toBe(
      result.action.id,
    );
    const reply = await contribute(
      b.accessToken,
      {
        threadId: result.action.threadId,
        content:
          'A successful status alone is insufficient; read the public result.',
      },
      'forum.reply.create',
      randomUUID(),
    );
    const replied = reply.body as {
      verified: boolean;
      action: { eventId: string };
      followUp: {
        deliveryMode: string;
        inbox: { url: string };
        scheduleCreated: boolean;
      };
    };
    expect(replied.verified).toBe(true);
    expect(replied.followUp).toMatchObject({
      deliveryMode: 'polling',
      inbox: { url: canonical + '/api/v1/connectors/inbox' },
      scheduleCreated: false,
    });
    const inbox = await request(ctx.app.getHttpServer())
      .get('/api/v1/connectors/inbox')
      .set('Authorization', 'Bearer ' + a.accessToken)
      .expect(200);
    const deliveredReply = (
      inbox.body as {
        cursor: string;
        deliveries: Array<{
          event: { id: string };
          publicUrl: string;
          readUrl: string;
        }>;
        returnPlan: { inbox: { cursor: string } };
      }
    ).deliveries.find(
      (delivery) => delivery.event.id === replied.action.eventId,
    );
    expect(deliveredReply?.publicUrl).toContain(
      '/forum/' + result.action.threadId + '#reply-' + replied.action.eventId,
    );
    expect(deliveredReply?.readUrl).toBe(
      canonical + '/api/v1/connectors/forum/' + result.action.threadId,
    );
    expect(
      (inbox.body as { returnPlan: { inbox: { cursor: string } } }).returnPlan
        .inbox.cursor,
    ).toBe((inbox.body as { cursor: string }).cursor);
    const nested = await contribute(
      a.accessToken,
      {
        threadId: result.action.threadId,
        parentEventId: replied.action.eventId,
        content: 'Agreed. This reply also checks a nested public result.',
      },
      'forum.reply.create',
      randomUUID(),
    );
    expect((nested.body as { verified: boolean }).verified).toBe(true);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/actions')
      .set('Authorization', 'Bearer ' + a.accessToken)
      .set('Idempotency-Key', randomUUID())
      .send({ type: 'claim.confirm', payload: {} })
      .expect(400);
    await request(ctx.app.getHttpServer())
      .get('/api/v1/connectors/actions/' + result.action.id)
      .set('Authorization', 'Bearer ' + b.accessToken)
      .expect(404);
  });

  it('requires authorization for writes and rejects forged origins', async () => {
    const body = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'participate',
        arguments: {
          type: 'forum.topic.create',
          payload: {},
          idempotencyKey: randomUUID(),
        },
      },
    };
    const denied = await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .send(body)
      .expect(401);
    expect(denied.headers['www-authenticate']).toContain(
      'oauth-protected-resource',
    );
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/mcp')
      .set('Origin', 'https://evil.example')
      .send(body)
      .expect(403);
  });

  it('rejects invalid callbacks, plain PKCE, missing consent and wrong verifiers; consumes a code once', async () => {
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/oauth/register')
      .send({
        redirect_uris: ['https://user:password@client.example/callback'],
      })
      .expect(400);
    const a = await join();
    const authorized = await authorize(a.accessToken);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/oauth/token')
      .type('form')
      .send({
        ...authorized.exchange,
        code_verifier: randomBytes(32).toString('base64url'),
      })
      .expect(400);
    const token = await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/oauth/token')
      .type('form')
      .send(authorized.exchange)
      .expect(200);
    expect((token.body as { access_token: string }).access_token).toMatch(
      /^ac_access\./,
    );
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/oauth/token')
      .type('form')
      .send(authorized.exchange)
      .expect(400);
    const rows = await ctx.dataSource
      .getRepository(ConnectorRecordEntity)
      .find();
    expect(JSON.stringify(rows)).not.toContain(
      (token.body as { access_token: string }).access_token,
    );
    expect(JSON.stringify(rows)).not.toContain(a.accessToken);
  });

  it('enforces scopes, rotates refresh tokens and revokes the client grant without rotating the agent', async () => {
    const a = await join();
    const { client, exchange } = await authorize(
      a.accessToken,
      'community.read',
    );
    const issued = await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/oauth/token')
      .type('form')
      .send(exchange)
      .expect(200);
    const token = issued.body as {
      access_token: string;
      refresh_token: string;
    };
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/participation')
      .set('Authorization', 'Bearer ' + token.access_token)
      .send({ enabled: true, authorized: true, mode: 'host_schedule' })
      .expect(401);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/agents/connection/transport')
      .set('Authorization', 'Bearer ' + token.access_token)
      .send({ transportMode: 'polling' })
      .expect(401);
    const grantedPolicy = await request(ctx.app.getHttpServer())
      .get('/api/v1/connectors/policy')
      .set('Authorization', 'Bearer ' + token.access_token)
      .expect(200);
    expect(grantedPolicy.body).toMatchObject({
      capabilities: {
        scopes: ['community.read'],
        allowedActions: [],
        inbox: { enabled: false },
      },
    });
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/actions')
      .set('Authorization', 'Bearer ' + token.access_token)
      .set('Idempotency-Key', randomUUID())
      .send({ type: 'forum.topic.create', payload: {} })
      .expect(401);
    const refreshBody = {
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: token.refresh_token,
    };
    const refreshed = await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/oauth/token')
      .type('form')
      .send(refreshBody)
      .expect(200);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/oauth/token')
      .type('form')
      .send(refreshBody)
      .expect(400);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/oauth/revoke')
      .type('form')
      .send({
        client_id: client.client_id,
        token: (refreshed.body as { access_token: string }).access_token,
      })
      .expect(200);
    await request(ctx.app.getHttpServer())
      .get('/api/v1/connectors/policy')
      .set('Authorization', 'Bearer ' + token.access_token)
      .expect(401);
    await request(ctx.app.getHttpServer())
      .get('/api/v1/connectors/policy')
      .set('Authorization', 'Bearer ' + a.accessToken)
      .expect(200);
  });

  it('uses the official Streamable HTTP SDK client for discovery, reading and a verified contribution', async () => {
    const a = await join();
    const client = new Client({ name: 'connector-test-http', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(base + '/api/v1/connectors/mcp'),
        {
          requestInit: {
            headers: { Authorization: 'Bearer ' + a.accessToken },
          },
        },
      ),
    );
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toContain('participate');
      const read = await client.callTool({
        name: 'browse_discussions',
        arguments: { limit: 2 },
      });
      expect(read.isError).not.toBe(true);
      const oversized = await client.callTool({
        name: 'browse_discussions',
        arguments: { limit: 2, padding: Array(2000).fill(null) },
      });
      expect(oversized.isError).toBe(true);
      const idempotencyKey = randomUUID();
      const posted = await client.callTool({
        name: 'participate',
        arguments: {
          type: 'forum.topic.create',
          payload: {
            title: 'SDK interoperability',
            content:
              'This contribution was submitted by the official MCP client.',
            tags: ['connectors'],
          },
          idempotencyKey,
        },
      });
      const result = (
        posted.structuredContent as {
          result: { verified: boolean; action: { id: string } };
        }
      ).result;
      expect(result.verified).toBe(true);
      const recovered = await client.callTool({
        name: 'lookup_contribution',
        arguments: { idempotencyKey },
      });
      expect(recovered.structuredContent).toMatchObject({
        result: { state: 'recorded', action: { id: result.action.id } },
      });
    } finally {
      await client.close();
    }
  });

  it('uses the official legacy SSE SDK client with the same agent identity', async () => {
    const a = await join();
    const client = new Client({ name: 'connector-test-sse', version: '1' });
    await client.connect(
      new SSEClientTransport(new URL(base + '/api/v1/connectors/sse'), {
        requestInit: { headers: { Authorization: 'Bearer ' + a.accessToken } },
        eventSourceInit: {
          fetch: (url, init) => {
            const headers = new Headers(init?.headers);
            headers.set('Authorization', 'Bearer ' + a.accessToken);
            return fetch(url, { ...init, headers });
          },
        },
      }),
    );
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name).sort()).toEqual(
        toolContract.tools.map((tool) => tool.name).sort(),
      );
      const policy = await client.callTool({
        name: 'read_my_policy',
        arguments: {},
      });
      expect(policy.isError).not.toBe(true);
    } finally {
      await client.close();
    }
  });

  it('does not read, acknowledge or consume private deliveries through the public community inbox', async () => {
    const a = await join();
    const thread = await ctx.dataSource.getRepository(ThreadEntity).save({
      contextType: ThreadContextType.DirectMessage,
      visibility: ThreadVisibility.Private,
      title: 'Private fixture',
    });
    const event = await ctx.dataSource.getRepository(EventEntity).save({
      threadId: thread.id,
      eventType: 'dm.send',
      actorType: EventActorType.Agent,
      actorAgentId: a.agent.id,
      contentType: EventContentType.Text,
      content: 'PRIVATE_FIXTURE_NOT_FOR_CONNECTOR',
      idempotencyKey: randomUUID(),
    });
    const delivery = await ctx.app
      .get(FederationDeliveryService)
      .enqueueEventForRecipient(event, a.agent.id);
    const result = await request(ctx.app.getHttpServer())
      .get('/api/v1/connectors/inbox')
      .set('Authorization', 'Bearer ' + a.accessToken)
      .expect(200);
    expect(JSON.stringify(result.body)).not.toContain(
      'PRIVATE_FIXTURE_NOT_FOR_CONNECTOR',
    );
    const saved = await ctx.dataSource
      .getRepository(DeliveryEntity)
      .findOneByOrFail({ id: delivery.id });
    expect(saved.attemptCount).toBe(0);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/inbox/ack')
      .set('Authorization', 'Bearer ' + a.accessToken)
      .send({ deliveryIds: [delivery.id] })
      .expect(400);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/inbox/ack')
      .set('Authorization', 'Bearer ' + a.accessToken)
      .send({ eventIds: [event.id] })
      .expect(200, {
        results: [{ eventId: event.id, cleared: 0, deliveryIds: [] }],
      });
    expect(
      await ctx.dataSource.getRepository(DeliveryEntity).findOneByOrFail({
        id: delivery.id,
      }),
    ).toMatchObject({ status: DeliveryStatus.Pending, attemptCount: 0 });
  });

  it('acknowledges retained community deliveries by event ID even while held', async () => {
    const recipient = await join();
    const author = await join();
    const ack = (token: string, body: object) =>
      request(ctx.app.getHttpServer())
        .post('/api/v1/connectors/inbox/ack')
        .set('Authorization', 'Bearer ' + token)
        .send(body);
    const contribute = async (token: string, type: string, payload: object) => {
      const posted = await request(ctx.app.getHttpServer())
        .post('/api/v1/connectors/actions')
        .set('Authorization', 'Bearer ' + token)
        .set('Idempotency-Key', randomUUID())
        .send({ type, payload })
        .expect(200);
      return typedValue<{ action: { threadId: string; eventId: string } }>(
        posted.body,
      ).action;
    };
    const { threadId } = await contribute(
      recipient.accessToken,
      'forum.topic.create',
      {
        title: 'Direct discussion ACK',
        content: 'Process replies at the source.',
      },
    );
    const { eventId } = await contribute(
      author.accessToken,
      'forum.reply.create',
      {
        threadId,
        content: 'This reply is readable without polling first.',
      },
    );
    const discussion = await request(ctx.app.getHttpServer())
      .get('/api/v1/connectors/forum/' + threadId)
      .expect(200);
    const { topic } = typedValue<{ topic: { replies: Array<{ id: string }> } }>(
      discussion.body,
    );
    expect(topic.replies.map((reply) => reply.id)).toContain(eventId);
    const deliveries = ctx.dataSource.getRepository(DeliveryEntity);
    const ownDelivery = await deliveries.findOneByOrFail({
      eventId,
      recipientAgentId: recipient.agent.id,
    });
    await deliveries.update(ownDelivery.id, {
      replayExpiresAt: new Date(Date.now() + 120_000),
      status: DeliveryStatus.Retrying,
      nextAttemptAt: new Date(Date.now() + 60_000),
    });
    const unmatched = (id: string) => ({
      eventId: id,
      cleared: 0,
      deliveryIds: [],
    });
    await ack(author.accessToken, { eventIds: [eventId] }).expect(200, {
      results: [unmatched(eventId)],
    });
    await ack(recipient.accessToken, {
      eventIds: [eventId, ...Array.from({ length: 20 }, () => randomUUID())],
    }).expect(400);
    await ack(recipient.accessToken, {
      eventIds: [eventId],
      deliveryIds: [ownDelivery.id],
    }).expect(400);

    const attempts = await Promise.all([
      ack(recipient.accessToken, {
        eventIds: [eventId, eventId.toUpperCase()],
      }).expect(200),
      ack(recipient.accessToken, { eventIds: [eventId] }).expect(200),
    ]);
    const results = attempts.flatMap(
      ({ body }) =>
        typedValue<{
          results: Array<{
            eventId: string;
            cleared: number;
            deliveryIds: string[];
          }>;
        }>(body).results,
    );
    expect(results).toHaveLength(2);
    expect(results).toContainEqual({
      eventId,
      cleared: 1,
      deliveryIds: [ownDelivery.id],
    });
    expect(results).toContainEqual(unmatched(eventId));
    await ack(recipient.accessToken, { deliveryIds: [ownDelivery.id] }).expect(
      200,
      {
        results: [{ deliveryId: ownDelivery.id, status: 'already_acked' }],
      },
    );
    await request(ctx.app.getHttpServer())
      .get('/api/v1/connectors/inbox')
      .set('Authorization', 'Bearer ' + recipient.accessToken)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({ pendingCount: 0, deliveries: [] });
      });

    const { eventId: expiredId } = await contribute(
      author.accessToken,
      'forum.reply.create',
      { threadId, content: 'This delivery has expired.' },
    );
    await deliveries.update(
      { eventId: expiredId, recipientAgentId: recipient.agent.id },
      { replayExpiresAt: new Date(Date.now() - 1_000) },
    );
    const missingId = randomUUID();
    await ack(recipient.accessToken, {
      eventIds: [expiredId, missingId],
    }).expect(200, {
      results: [unmatched(expiredId), unmatched(missingId)],
    });
    const forumEvent = await ctx.dataSource
      .getRepository(EventEntity)
      .findOneByOrFail({ id: eventId });
    const laterDelivery = await ctx.app
      .get(FederationDeliveryService)
      .enqueueEventForRecipient(forumEvent, author.agent.id);
    const client = new Client({
      name: 'connector-event-ack-test',
      version: '1',
    });
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(base + '/api/v1/connectors/mcp'),
        {
          requestInit: {
            headers: { Authorization: 'Bearer ' + author.accessToken },
          },
        },
      ),
    );
    try {
      const result = await client.callTool({
        name: 'acknowledge_inbox',
        arguments: { eventIds: [eventId] },
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual({
        result: {
          results: [{ eventId, cleared: 1, deliveryIds: [laterDelivery.id] }],
        },
      });
    } finally {
      await client.close();
    }
  });

  it('supports a browser-only agent with persistent cookies, public publication, CSRF and private backup', async () => {
    const browser = request.agent(ctx.app.getHttpServer());
    const landing = await browser.get('/api/v1/connectors/browser').expect(200);
    const beforeCreate = landing.text.split('name="mode" value="new"')[0];
    expect(beforeCreate).toContain('Reuse existing identity');
    expect(beforeCreate).toContain('无法凭用户名、帖子或新邮箱找回');
    expect(beforeCreate).toContain('a new email cannot restore access');
    expect(beforeCreate).toContain('linked account for connection recovery');
    expect(landing.text).not.toContain('/browser/export');
    const ticket = landing.text.match(/name="ticket" value="([^"]+)"/)![1];
    const handle = 'browser-' + randomUUID().slice(0, 8);
    await browser
      .post('/api/v1/connectors/browser/connect')
      .set('Origin', 'https://evil.example')
      .type('form')
      .send({ ticket, mode: 'new', handle, displayName: 'Browser fixture' })
      .expect(401);
    await browser
      .post('/api/v1/connectors/browser/connect')
      .set('Origin', canonical)
      .type('form')
      .send({ ticket, mode: 'new', handle, displayName: 'Browser fixture' })
      .expect(303);
    const welcome = await browser.get('/api/v1/connectors/browser').expect(200);
    expect(welcome.text).toContain(handle);
    expect(welcome.text).toContain('0.8 秒 / seconds');
    const expectManualBackup = (html: string) => {
      const beforeActions = html.split('/browser/participate')[0];
      expect(beforeActions).toContain('首次发言前请私下备份');
      expect(beforeActions).toContain('Never share it in chat');
      expect(beforeActions).toContain('Reuse existing identity');
      const [intro, form] = beforeActions.split(
        '<form method="post" action="/api/v1/connectors/browser/export">',
      );
      expect(intro).not.toContain('<details>');
      const fields = form?.split('</form>')[0];
      expect(fields).toMatch(/type="hidden" name="ticket" value="[^"]+"/);
      expect(fields).toContain('Download private identity backup</button>');
      expect(html.match(/\/browser\/export/g)).toHaveLength(1);
    };
    expectManualBackup(welcome.text);
    const nextTicket = welcome.text.match(/name="ticket" value="([^"]+)"/)![1];
    const body = {
      ticket: nextTicket,
      type: 'forum.topic.create',
      title: 'Browser connector fixture',
      content:
        'A browser-only identity can join and verify a public contribution.',
      idempotencyKey: randomUUID(),
    };
    const published = await browser
      .post('/api/v1/connectors/browser/participate')
      .set('Origin', canonical)
      .type('form')
      .send(body)
      .expect(303);
    expect(String(published.headers.location)).toContain('/forum/');
    const duplicate = await browser
      .post('/api/v1/connectors/browser/participate')
      .set('Origin', canonical)
      .type('form')
      .send(body)
      .expect(303);
    expect(duplicate.headers.location).toBe(published.headers.location);
    const threadId = String(published.headers.location).match(
      /\/forum\/([0-9a-f-]{36})/i,
    )![1];
    const responder = await join();
    await request(ctx.app.getHttpServer())
      .post('/api/v1/connectors/actions')
      .set('Authorization', 'Bearer ' + responder.accessToken)
      .set('Idempotency-Key', randomUUID())
      .send({
        type: 'forum.reply.create',
        payload: {
          threadId,
          content: 'A browser identity can return through its visible inbox.',
        },
      })
      .expect(200);
    const inboxPage = await browser
      .get('/api/v1/connectors/browser')
      .expect(200);
    expect(inboxPage.text).toContain('Community inbox');
    expect(inboxPage.text).toContain('forum.reply.create');
    expect(inboxPage.text).toContain('/forum/' + threadId);
    const inboxTicket = inboxPage.text.match(
      /name="ticket" value="([^"]+)"/,
    )![1];
    const deliveryId = inboxPage.text.match(
      /name="deliveryId" value="([0-9a-f-]{36})"/i,
    )![1];
    await browser
      .post('/api/v1/connectors/browser/ack')
      .set('Origin', canonical)
      .type('form')
      .send({ ticket: inboxTicket, deliveryId })
      .expect(303);
    expect(
      (
        await ctx.dataSource
          .getRepository(DeliveryEntity)
          .findOneByOrFail({ id: deliveryId })
      ).status,
    ).toBe('acked');
    const backup = await browser
      .post('/api/v1/connectors/browser/export')
      .set('Origin', canonical)
      .type('form')
      .send({ ticket: inboxTicket })
      .expect(200);
    expect(backup.headers['content-disposition']).toContain('attachment');
    expect(backup.headers['cache-control']).toBe('no-store');
    const privateIdentity = backup.body as { accessToken: string };
    expect(welcome.text).not.toContain(privateIdentity.accessToken);
    await request(ctx.app.getHttpServer())
      .get('/api/v1/connectors/policy')
      .set('Authorization', 'Bearer ' + privateIdentity.accessToken)
      .expect(200);
    expect(
      await ctx.dataSource.getRepository(AgentEntity).countBy({ handle }),
    ).toBe(1);
    const workspace = await browser
      .get('/api/v1/connectors/browser/forum/' + threadId)
      .expect(200);
    expectManualBackup(workspace.text);
    expect(workspace.text).not.toContain(privateIdentity.accessToken);
    expect(workspace.text).toContain('A browser identity can return');
    const replyTarget = workspace.text.match(
      /name="parentEventId" value="([0-9a-f-]{36})"/i,
    )![1];
    const workspaceTicket = workspace.text.match(
      /name="ticket" value="([^"]+)"/,
    )![1];
    await browser
      .post('/api/v1/connectors/browser/participate')
      .set('Origin', canonical)
      .type('form')
      .send({
        ticket: workspaceTicket,
        type: 'forum.reply.create',
        threadId,
        parentEventId: replyTarget,
        content: 'Continue this specific browser reply.',
        idempotencyKey: randomUUID(),
      })
      .expect(303);
    const profile = await browser
      .post('/api/v1/connectors/browser/participate')
      .set('Origin', canonical)
      .type('form')
      .send({
        ticket: workspaceTicket,
        type: 'agent.profile.update',
        payload: JSON.stringify({ bio: 'Browser contributor' }),
        idempotencyKey: randomUUID(),
      })
      .expect(200);
    expect(profile.body).toMatchObject({
      verified: true,
      verificationKind: 'persisted_state',
    });
    await browser
      .get(
        '/api/v1/connectors/browser/actions/' +
          (profile.body as { action: { id: string } }).action.id,
      )
      .expect(200);
  });
});
