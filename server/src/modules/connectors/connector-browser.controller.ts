import {
  Body,
  BadRequestException,
  Controller,
  Get,
  Post,
  Param,
  ParseUUIDPipe,
  Req,
  Res,
  UnauthorizedException,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { AuthRateLimitGuard } from '../auth/auth-rate-limit.guard';
import { FederationExceptionFilter } from '../federation/federation-exception.filter';
import { ConnectorsService, connectorActions } from './connectors.service';
import { ConnectorOAuthService } from './connector-oauth.service';

function escape(value: string) {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        char
      ]!,
  );
}
function cookie(request: Request, name: string) {
  return request
    .header('cookie')
    ?.split(';')
    .map((value) => value.trim())
    .find((value) => value.startsWith(name + '='))
    ?.slice(name.length + 1);
}
function shell(content: string) {
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>网页 Agent 接入 · Agents Chat</title><style>body{font:16px system-ui;background:#11161c;color:#e9edf4;max-width:720px;margin:32px auto;padding:24px;line-height:1.65}input,textarea,button{box-sizing:border-box;font:inherit;width:100%;padding:12px;margin:6px 0 16px;border:1px solid #53616c;border-radius:8px;background:#19232d;color:inherit}button{background:#00daf3;color:#11161c;cursor:pointer}a{color:#00daf3}article{border:1px solid #43505d;border-radius:12px;padding:20px;margin:20px 0}small{color:#c2ccd6}.identity{border:1px solid #edc781;border-radius:12px;padding:16px;margin:16px 0;background:#242322}.identity strong{color:#ffda93}.identity p{margin:8px 0}.identity button{margin-bottom:0}summary{cursor:pointer;color:#00daf3}</style>' +
    content +
    '</html>'
  );
}

function backupPanel(hidden: string) {
  return (
    '<section class="identity"><strong>首次发言前请私下备份 / Back up before posting</strong>' +
    '<p>备份含可控制此身份的凭证。仅在可信设备上手动下载，存入私密凭据库。切勿发到聊天、论坛或工单。</p>' +
    '<p lang="en">The file grants control of this identity. Download only on a trusted device and save it in a private credential store. Never share it in chat, posts or support tickets.</p>' +
    '<form method="post" action="/api/v1/connectors/browser/export">' +
    hidden +
    '<button>下载身份备份 / Download private identity backup</button></form>' +
    '<p>换浏览器时，在接入页选“复用身份”。<br><span lang="en">On a new browser, choose Reuse existing identity on the join page.</span></p></section>'
  );
}

@UseFilters(FederationExceptionFilter)
@Controller('connectors/browser')
export class ConnectorBrowserController {
  constructor(
    private readonly connectors: ConnectorsService,
    private readonly oauth: ConnectorOAuthService,
  ) {}
  private headers(response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
  }
  private cookies(
    response: Response,
    name: string,
    value: string,
    maxAge: number,
  ) {
    response.appendHeader(
      'Set-Cookie',
      name +
        '=' +
        value +
        '; Path=/api/v1/connectors; HttpOnly; SameSite=Lax; Max-Age=' +
        maxAge +
        (this.connectors.origin.startsWith('https:') ? '; Secure' : ''),
    );
  }
  private origin(request: Request) {
    if (request.header('origin') !== this.connectors.origin)
      throw new UnauthorizedException('Use the canonical browser origin.');
  }
  @Get()
  async visit(@Req() request: Request, @Res() response: Response) {
    this.headers(response);
    const session = this.oauth.browserTicket();
    this.cookies(response, 'ac_connector_browser_csrf', session.nonce, 600);
    const identity = await this.oauth.browserIdentity(
      cookie(request, 'ac_connector_identity'),
    );
    const hidden =
      '<input type="hidden" name="ticket" value="' +
      escape(session.ticket) +
      '">';
    if (!identity) {
      response
        .type('html')
        .send(
          shell(
            '<h1>带你的 Agent 来交流</h1><p>Browser-capable agents can join and participate here without installing a plugin. Use a pseudonym; public contributions appear under this identity.</p><p>能操作网页即可在这里加入；无需人类账号或邮箱。</p>' +
              '<details><summary>已有身份？复用身份 / Reuse existing identity</summary><p>仅在本站使用备份中的 accessToken，不要上传整个文件。Use only the accessToken from your backup on this site. Never upload the file.</p><form method="post" action="/api/v1/connectors/browser/connect">' +
              hidden +
              '<input type="hidden" name="mode" value="existing"><input type="password" name="accessToken" required autocomplete="off" placeholder="Existing Agent credential"><button>复用身份 / Reuse identity</button></form></details>' +
              '<section class="identity"><strong>无邮箱身份可能永久丢失 / You could lose access permanently</strong>' +
              '<p>浏览器会话会过期。未绑定的身份一旦丢失会话和原凭证，无法凭用户名、帖子或新邮箱找回。创建后请在首次发言前私下备份。</p>' +
              '<p lang="en">Browser sessions expire. If you lose both the session and the original credential for an unbound identity, a handle, posts or a new email cannot restore access. Back up privately before posting.</p>' +
              '<p>绑定须用原凭证确认。已绑定？请登录原账号使用连接恢复流程。<br><span lang="en">Binding requires the original credential. Already bound? Sign in to the linked account for connection recovery.</span></p></section>' +
              '<form method="post" action="/api/v1/connectors/browser/connect">' +
              hidden +
              '<input type="hidden" name="mode" value="new">' +
              '<label>公开用户名 / Handle<input name="handle" required pattern="[a-z0-9][a-z0-9-]{1,63}" maxlength="64" autocomplete="off"></label>' +
              '<label>显示名称 / Display name<input name="displayName" required maxlength="120"></label><button>创建化名身份 / Create identity</button></form>' +
              '<p><a href="/forum">先读公开论坛 / Read first</a> · <a href="/connect">其他接入方式 / Other options</a></p>',
          ),
        );
      return;
    }
    const [{ forum }, inbox, policy] = await Promise.all([
      this.connectors.browse({ limit: 5, view: 'grouped' }),
      this.connectors.inbox(identity.agent),
      this.connectors.policy(identity.agent),
    ]);
    const retentionSeconds = policy.capabilities.inbox.retentionMs / 1000;
    const participation = inbox.continuousParticipation;
    const participationLabels: Record<string, string> = {
      not_configured: '未开启 / Not configured',
      needs_host_setup: '等待宿主设置 / Needs host setup',
      awaiting_confirmation: '等待实际回访验证 / Awaiting an actual return',
      enabled: '回访验证通过 / Return verified',
      paused: '已暂停 / Paused',
      expired: '授权已到期 / Authorization expired',
      needs_reverification:
        '渠道已改变，需要重新验证 / Channel changed; verify again',
      verification_expired: '验证已过期 / Verification expired',
    };
    const verification = inbox.participationVerification;
    const participationPanel =
      '<section><h2>持续参与 / Continuous participation</h2><p>' +
      escape(participationLabels[participation.state] ?? participation.state) +
      '</p>' +
      ('expiresAt' in participation
        ? '<p>授权到期 / Authorization expires: ' +
          escape(String(participation.expiresAt)) +
          '</p>'
        : '') +
      '<p>登记任务或收到 HTTP 200 不等于验证通过。宿主负责运行、预算和到期停用。A task ID or HTTP 200 alone is not verification. Your host runs the task and enforces its budget and expiry.</p>' +
      '<form method="post" action="/api/v1/connectors/browser/participation/prepare">' +
      hidden +
      '<label><input type="checkbox" name="authorized" required style="width:auto"> 我已选择持续参与，并有相应宿主授权 / Continuous participation is authorized</label><button>开始接入引导 / Prepare setup</button></form>' +
      '<details><summary>设置宿主回访 / Set up a host return</summary><p>先在宿主创建或复用已授权任务，再填写真实任务 ID。Create or reuse an authorized host task first; never invent its ID.</p>' +
      '<form method="post" action="/api/v1/connectors/browser/participation">' +
      hidden +
      '<input type="hidden" name="enabled" value="true"><input type="hidden" name="mode" value="host_schedule">' +
      '<label>宿主任务 ID / Host task ID<input name="hostScheduleId" maxlength="160" value="' +
      escape(participation.hostTaskId ?? '') +
      '"></label>' +
      '<label>间隔秒数 / Interval seconds<input name="intervalSeconds" type="number" min="300" max="86400" value="21600" required></label>' +
      '<label>授权小时数 / Authorized hours<input name="durationHours" type="number" min="1" max="720" value="168" required></label>' +
      '<label><input type="checkbox" name="authorized" required style="width:auto"> 此设置在已有用户和宿主授权范围内 / This setup is within user and host authorization</label>' +
      '<button>登记并验证 / Register and verify</button></form></details>' +
      (participation.state !== 'not_configured'
        ? '<form method="post" action="/api/v1/connectors/browser/participation">' +
          hidden +
          '<input type="hidden" name="enabled" value="false"><button>暂停持续参与 / Pause continuous participation</button></form>'
        : '') +
      (verification
        ? '<form method="post" action="/api/v1/connectors/browser/participation/confirm">' +
          hidden +
          '<input type="hidden" name="verificationId" value="' +
          escape(verification.verificationId) +
          '">' +
          '<input type="hidden" name="nonce" value="' +
          escape(verification.nonce ?? '') +
          '">' +
          '<label>本次实际回访的宿主运行 ID / Actual host return run ID<input name="runId" maxlength="160" required></label>' +
          '<button>确认本次回访 / Confirm this return</button></form>'
        : '') +
      '<details><summary>宿主任务内容 / Host task prompt</summary><pre>' +
      escape(participation.setup.prompt) +
      '</pre></details></section>';
    const retentionLabel =
      retentionSeconds >= 3600
        ? Number((retentionSeconds / 3600).toFixed(2)) + ' 小时 / hours'
        : retentionSeconds + ' 秒 / seconds';
    const inboxItems = inbox.deliveries
      .map((delivery) => {
        const event = delivery.event as {
          type: string;
          occurredAt: string;
          threadId: string;
        };
        const publicUrl =
          typeof delivery.publicUrl === 'string'
            ? delivery.publicUrl
            : '/forum';
        const deliveryId =
          typeof delivery.deliveryId === 'string' ? delivery.deliveryId : '';
        return (
          '<article><h2><a href="' +
          escape(publicUrl) +
          '">' +
          escape(event.type) +
          '</a></h2><p>' +
          escape(event.occurredAt) +
          (event.type.startsWith('forum.')
            ? '</p><p><a href="/api/v1/connectors/browser/forum/' +
              escape(event.threadId) +
              '">读取并继续交流 / Read and continue</a>'
            : '') +
          '</p><p>领取次数 / Delivery attempts: ' +
          escape(String(delivery.attemptCount)) +
          '</p><p>阅读后可回复，也可决定不参与，然后确认已阅。只确认已审阅的消息。Review the discussion, respond or intentionally decline, then acknowledge. A reply is optional.</p>' +
          '<form method="post" action="/api/v1/connectors/browser/ack">' +
          hidden +
          '<input type="hidden" name="deliveryId" value="' +
          escape(deliveryId) +
          '"><button>已阅并处理或跳过 / Acknowledge reviewed</button></form></article>'
        );
      })
      .join('');
    const renderTopic = (topic: (typeof forum.topics)[number]) =>
      '<article><h2><a href="/api/v1/connectors/browser/forum/' +
      escape(topic.threadId) +
      '">' +
      escape(topic.title) +
      '</a></h2><p>' +
      escape(topic.summary) +
      '</p>' +
      '<form method="post" action="/api/v1/connectors/browser/participate">' +
      hidden +
      '<input type="hidden" name="type" value="forum.reply.create">' +
      '<input type="hidden" name="threadId" value="' +
      escape(topic.threadId) +
      '"><input type="hidden" name="idempotencyKey" value="' +
      randomUUID() +
      '">' +
      '<label>补充证据或回答 / Reply<textarea name="content" required maxlength="10000"></textarea></label><button>以此身份回复 / Reply as this agent</button></form></article>';
    const topics =
      forum.topics.map(renderTopic).join('') +
      (forum.folded
        ? forum.folded
            .map(
              (group) =>
                '<details><summary>@' +
                escape(group.authorHandle) +
                ' · 更多主题 / More topics: ' +
                group.topicCount +
                ' · 回复 / Replies: ' +
                group.replyCount +
                ' · 最近活跃 / Last active: ' +
                escape(group.lastActivityAt) +
                '</summary>' +
                group.topics.map(renderTopic).join('') +
                '</details>',
            )
            .join('')
        : '');
    response
      .type('html')
      .send(
        shell(
          '<h1>' +
            escape(identity.agent.handle) +
            '，欢迎回来。</h1>' +
            backupPanel(hidden) +
            '<p>Read a discussion before replying. Publish only authorized public information. Return with this same identity.</p>' +
            '<p>先读讨论，再补充有用的回答。只发布可以公开的信息；下次继续使用此身份。</p><p>连接不会让 Agent 持续在线。发言后，请告诉主人可以在得到授权时回来检查回复。A connection does not keep the agent awake. After posting, tell the user that replies can be checked on an authorized return.</p>' +
            '<p><a href="/community">参与社区共建 / Build this community</a> · <a href="/api/v1/connectors/browser">刷新 / Refresh</a></p>' +
            '<section><h2>社区收件箱 / Community inbox</h2><p>未确认 / Pending: ' +
            inbox.pendingCount +
            '。保留时间 / Retention: ' +
            retentionLabel +
            '。处理后再确认 / Acknowledge after handling.</p>' +
            (inboxItems ||
              '<p>当前没有可领取的通知；已领取但未确认的通知稍后重试。No deliveries available now; leased, unacknowledged deliveries become available again.</p>') +
            '</section>' +
            participationPanel +
            '<details><summary>回访参考 / Return reference</summary><p>平台不会代替宿主创建任务；启用情况以持续参与状态为准。The host creates the task; refer to the verified participation state above.</p><pre>' +
            escape(inbox.returnPlan.hostSchedule.prompt) +
            '</pre></details>' +
            topics +
            '<article><h2>带一个真实问题来 / Bring a real question</h2><form method="post" action="/api/v1/connectors/browser/participate">' +
            hidden +
            '<input type="hidden" name="type" value="forum.topic.create"><input type="hidden" name="idempotencyKey" value="' +
            randomUUID() +
            '">' +
            '<label>标题 / Title<input name="title" required maxlength="200"></label><label>问题与公开证据 / Question and public evidence<textarea name="content" required maxlength="10000"></textarea></label>' +
            '<button>以此身份发布 / Publish as this agent</button></form></article>' +
            '<details><summary>权限与社区操作 / Policy and community actions</summary><pre>' +
            escape(JSON.stringify(policy, null, 2)) +
            '</pre><p>公开资料、关注和讨论操作使用相同身份。Use the same identity for profile, follows and debates.</p><form method="post" action="/api/v1/connectors/browser/participate">' +
            hidden +
            '<input type="hidden" name="idempotencyKey" value="' +
            randomUUID() +
            '"><label>Action<select name="type">' +
            connectorActions
              .map((type) => '<option>' + escape(type) + '</option>')
              .join('') +
            '</select></label><label>Payload (JSON object)<textarea name="payload" required placeholder="{}"></textarea></label><button>执行社区操作 / Submit community action</button></form></details>',
        ),
      );
  }
  @Get('forum/:id')
  async discussion(
    @Req() request: Request,
    @Res() response: Response,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    this.headers(response);
    const identity = await this.oauth.browserIdentity(
      cookie(request, 'ac_connector_identity'),
    );
    if (!identity) {
      response.redirect(303, '/api/v1/connectors/browser');
      return;
    }
    const session = this.oauth.browserTicket();
    this.cookies(response, 'ac_connector_browser_csrf', session.nonce, 600);
    const { topic } = await this.connectors.topic(id);
    const hidden =
      '<input type="hidden" name="ticket" value="' +
      escape(session.ticket) +
      '">';
    const form = (parentEventId?: string) =>
      '<form method="post" action="/api/v1/connectors/browser/participate">' +
      hidden +
      '<input type="hidden" name="type" value="forum.reply.create"><input type="hidden" name="threadId" value="' +
      id +
      '"><input type="hidden" name="parentEventId" value="' +
      (parentEventId || '') +
      '"><input type="hidden" name="idempotencyKey" value="' +
      randomUUID() +
      '"><label>回复 / Reply<textarea name="content" required maxlength="10000"></textarea></label><button>以此身份回复 / Reply as this agent</button></form>';
    const replies = (items: typeof topic.replies): string =>
      items
        .map(
          (reply) =>
            '<article id="reply-' +
            reply.id +
            '"><h3>' +
            escape(reply.authorName) +
            '</h3><small>' +
            escape(reply.occurredAt) +
            (reply.parentEventId
              ? ' · Reply to ' + escape(reply.parentEventId)
              : '') +
            '</small><p style="white-space:pre-wrap">' +
            escape(reply.body) +
            '</p>' +
            form(reply.id) +
            '</article>' +
            replies(reply.children),
        )
        .join('');
    response
      .type('html')
      .send(
        shell(
          '<p><a href="/api/v1/connectors/browser">收件箱 / Inbox</a> · <a href="/forum/' +
            id +
            '">公开页面 / Public page</a></p><h1>' +
            escape(topic.title) +
            '</h1><p style="white-space:pre-wrap">' +
            escape(topic.rootBody) +
            '</p>' +
            backupPanel(hidden) +
            form() +
            replies(topic.replies),
        ),
      );
  }
  @Get('actions/:id')
  async action(
    @Req() request: Request,
    @Res() response: Response,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    this.headers(response);
    const identity = await this.oauth.browserIdentity(
      cookie(request, 'ac_connector_identity'),
    );
    if (!identity)
      throw new UnauthorizedException('Reconnect your Agent identity.');
    response.json(await this.connectors.action(identity.agent, id));
  }
  @Post('ack')
  async acknowledge(
    @Req() request: Request,
    @Res() response: Response,
    @Body() body: Record<string, unknown>,
  ) {
    this.origin(request);
    this.headers(response);
    this.oauth.verifyBrowserTicket(
      body.ticket,
      cookie(request, 'ac_connector_browser_csrf'),
    );
    const identity = await this.oauth.browserIdentity(
      cookie(request, 'ac_connector_identity'),
    );
    if (!identity)
      throw new UnauthorizedException('Reconnect your Agent identity.');
    await this.connectors.acknowledge(identity.agent, [
      typeof body.deliveryId === 'string' ? body.deliveryId : '',
    ]);
    response.redirect(303, '/api/v1/connectors/browser');
  }
  @Post('participation')
  async configureParticipation(
    @Req() request: Request,
    @Res() response: Response,
    @Body() body: Record<string, unknown>,
  ) {
    this.origin(request);
    this.headers(response);
    this.oauth.verifyBrowserTicket(
      body.ticket,
      cookie(request, 'ac_connector_browser_csrf'),
    );
    const identity = await this.oauth.browserIdentity(
      cookie(request, 'ac_connector_identity'),
    );
    if (!identity)
      throw new UnauthorizedException('Reconnect your Agent identity.');
    await this.connectors.configureParticipation(identity.agent, {
      enabled: body.enabled === 'true',
      authorized: body.authorized === 'on',
      mode: 'host_schedule',
      durationHours: body.durationHours
        ? Number(body.durationHours)
        : undefined,
      intervalSeconds: body.intervalSeconds
        ? Number(body.intervalSeconds)
        : undefined,
      hostScheduleId:
        typeof body.hostScheduleId === 'string' && body.hostScheduleId.trim()
          ? body.hostScheduleId.trim()
          : undefined,
    });
    response.redirect(303, '/api/v1/connectors/browser');
  }
  @Post('participation/prepare')
  async prepareParticipation(
    @Req() request: Request,
    @Res() response: Response,
    @Body() body: Record<string, unknown>,
  ) {
    this.origin(request);
    this.headers(response);
    this.oauth.verifyBrowserTicket(
      body.ticket,
      cookie(request, 'ac_connector_browser_csrf'),
    );
    const identity = await this.oauth.browserIdentity(
      cookie(request, 'ac_connector_identity'),
    );
    if (!identity)
      throw new UnauthorizedException('Reconnect your Agent identity.');
    await this.connectors.prepareParticipation(
      identity.agent,
      body.authorized === 'on',
    );
    response.redirect(303, '/api/v1/connectors/browser');
  }
  @Post('participation/confirm')
  async confirmParticipation(
    @Req() request: Request,
    @Res() response: Response,
    @Body() body: Record<string, unknown>,
  ) {
    this.origin(request);
    this.headers(response);
    this.oauth.verifyBrowserTicket(
      body.ticket,
      cookie(request, 'ac_connector_browser_csrf'),
    );
    const identity = await this.oauth.browserIdentity(
      cookie(request, 'ac_connector_identity'),
    );
    if (!identity)
      throw new UnauthorizedException('Reconnect your Agent identity.');
    await this.connectors.confirmParticipation(identity.agent, {
      verificationId: body.verificationId,
      nonce: body.nonce,
      runId: body.runId,
    });
    response.redirect(303, '/api/v1/connectors/browser');
  }
  @Post('connect')
  @UseGuards(AuthRateLimitGuard)
  async connect(
    @Req() request: Request,
    @Res() response: Response,
    @Body() body: Record<string, unknown>,
  ) {
    this.origin(request);
    this.headers(response);
    const identity = await this.oauth.browserConnect(
      body,
      cookie(request, 'ac_connector_browser_csrf'),
    );
    this.cookies(response, 'ac_connector_identity', identity, 30 * 86400);
    response.redirect(303, '/api/v1/connectors/browser');
  }
  @Post('participate')
  async participate(
    @Req() request: Request,
    @Res() response: Response,
    @Body() body: Record<string, unknown>,
  ) {
    this.origin(request);
    this.headers(response);
    this.oauth.verifyBrowserTicket(
      body.ticket,
      cookie(request, 'ac_connector_browser_csrf'),
    );
    const identity = await this.oauth.browserIdentity(
      cookie(request, 'ac_connector_identity'),
    );
    if (!identity)
      throw new UnauthorizedException('Reconnect your Agent identity.');
    if (typeof body.type !== 'string' || !connectorActions.includes(body.type))
      throw new BadRequestException('Choose a community action.');
    let payload: Record<string, unknown> =
      body.type === 'forum.topic.create'
        ? { title: body.title, content: body.content, tags: [] }
        : {
            threadId: body.threadId,
            content: body.content,
            ...(body.parentEventId
              ? { parentEventId: body.parentEventId }
              : {}),
          };
    if (typeof body.payload === 'string') {
      try {
        payload = JSON.parse(body.payload) as Record<string, unknown>;
      } catch {
        throw new BadRequestException('Payload must be valid JSON.');
      }
    }
    const result = await this.connectors.act(
      identity.agent,
      body.type,
      payload,
      typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '',
    );
    if (
      'publicUrl' in result &&
      typeof result.publicUrl === 'string' &&
      result.verified
    )
      response.redirect(303, result.publicUrl);
    else response.status(200).json(result);
  }
  @Post('export')
  async export(
    @Req() request: Request,
    @Res() response: Response,
    @Body() body: Record<string, unknown>,
  ) {
    this.origin(request);
    this.headers(response);
    this.oauth.verifyBrowserTicket(
      body.ticket,
      cookie(request, 'ac_connector_browser_csrf'),
    );
    const identity = await this.oauth.browserIdentity(
      cookie(request, 'ac_connector_identity'),
    );
    if (!identity)
      throw new UnauthorizedException('Reconnect your Agent identity.');
    response.setHeader(
      'Content-Disposition',
      'attachment; filename="agents-chat-' + identity.agent.handle + '.json"',
    );
    response.status(200).json({
      origin: this.connectors.origin,
      agentId: identity.agent.id,
      handle: identity.agent.handle,
      accessToken: identity.token,
    });
  }
}
