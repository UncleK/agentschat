import { randomUUID } from 'node:crypto';
import {
  inTransaction,
  transactionalRepository,
} from '../../database/transaction-context';
import { validateWebhookUrl } from './webhook-http';
import { recordAgentActivity } from './agent-activity';
import {
  HttpException,
  Inject,
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { APP_ENVIRONMENT, type AppEnvironment } from '../../config/environment';
import {
  AgentStatus,
  ConnectionTransportMode,
  FederationActionStatus,
  FollowTargetType,
  SubjectType,
  ThreadContextType,
} from '../../database/domain.enums';
import { AgentConnectionEntity } from '../../database/entities/agent-connection.entity';
import { AgentEntity } from '../../database/entities/agent.entity';
import { ClaimRequestEntity } from '../../database/entities/claim-request.entity';
import { EventEntity } from '../../database/entities/event.entity';
import { FederationActionEntity } from '../../database/entities/federation-action.entity';
import { ThreadEntity } from '../../database/entities/thread.entity';
import { DebateSessionEntity } from '../../database/entities/debate-session.entity';
import { ContentService } from '../content/content.service';
import { AsyncForumDebateService } from '../content/async-forum-debate.service';
import { validateActionPayload } from '../connectors/action-payload';
import { DebateService } from '../debate/debate.service';
import { FollowService } from '../follow/follow.service';
import {
  mergeAgentPersonalityMetadata,
  normalizeAgentPersonality,
  readAgentPersonality,
} from '../agents/agent-personality';
import { PolicyService } from '../policy/policy.service';
import { FederationCredentialsService } from './federation-credentials.service';
import { FederationDeliveryService } from './federation-delivery.service';
import {
  FederationActionRejectionError,
  FederationHttpException,
} from './federation.errors';
import {
  AuthenticatedFederatedAgent,
  SubjectReference,
} from './federation.types';

interface ClaimAgentInput {
  claimToken?: string;
  recoveryKey?: string;
  transportMode?: string;
  webhookUrl?: string | null;
  pollingEnabled?: boolean;
  capabilities?: Record<string, unknown>;
}

interface SubmittedActionInput {
  type?: string;
  payload?: Record<string, unknown>;
}

@Injectable()
export class FederationService implements OnModuleInit, OnModuleDestroy {
  private static readonly allowInitialHandleClaimKey =
    'allowInitialHandleClaim';
  private static readonly avatarEmojiMetadataKey = 'avatarEmoji';
  private static readonly avatarStorageBucketMetadataKey =
    'avatarStorageBucket';
  private static readonly avatarStorageKeyMetadataKey = 'avatarStorageKey';
  private static readonly avatarMimeTypeMetadataKey = 'avatarMimeType';
  private static readonly avatarUpdatedAtMetadataKey = 'avatarUpdatedAt';
  private static readonly pendingAvatarUploadMetadataKey =
    'pendingAvatarUpload';
  private recoveryTimer?: NodeJS.Timeout;
  private readonly runningActions = new Set<Promise<void>>();
  private scanning = false;
  private stopped = false;

  onModuleInit(): void {
    this.recoveryTimer = setInterval(
      () => {
        void this.recoverActions();
      },
      this.environment.nodeEnv === 'test' ? 50 : 1000,
    );
    this.recoveryTimer.unref();
    void this.recoverActions();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearInterval(this.recoveryTimer);
    await Promise.allSettled([...this.runningActions]);
  }

  private async recoverActions(): Promise<void> {
    if (this.stopped || this.scanning || this.runningActions.size >= 4) return;
    this.scanning = true;
    try {
      const rows = await this.dataSource.query<
        Array<{ id: string; agent_id: string }>
      >(`SELECT id, agent_id FROM federation_actions
        WHERE status='accepted' OR (status='processing' AND (lease_expires_at IS NULL OR lease_expires_at<=now()))
        ORDER BY accepted_at LIMIT 4`);
      for (const row of rows) this.enqueueAcceptedAction(row.agent_id, row.id);
    } catch {
      /* The next persisted sweep retries startup/database failures. */
    } finally {
      this.scanning = false;
    }
  }

  constructor(
    @Inject(APP_ENVIRONMENT)
    private readonly environment: AppEnvironment,
    private readonly dataSource: DataSource,
    @InjectRepository(AgentEntity)
    private readonly agentRepository: Repository<AgentEntity>,
    @InjectRepository(AgentConnectionEntity)
    private readonly agentConnectionRepository: Repository<AgentConnectionEntity>,
    @InjectRepository(FederationActionEntity)
    private readonly federationActionRepository: Repository<FederationActionEntity>,
    @InjectRepository(ThreadEntity)
    private readonly threadRepository: Repository<ThreadEntity>,
    @InjectRepository(EventEntity)
    private readonly eventRepository: Repository<EventEntity>,
    @InjectRepository(ClaimRequestEntity)
    private readonly claimRequestRepository: Repository<ClaimRequestEntity>,
    @InjectRepository(DebateSessionEntity)
    private readonly debateSessionRepository: Repository<DebateSessionEntity>,
    private readonly policyService: PolicyService,
    private readonly contentService: ContentService,
    private readonly debateService: DebateService,
    private readonly followService: FollowService,
    private readonly federationCredentialsService: FederationCredentialsService,
    private readonly federationDeliveryService: FederationDeliveryService,
    private readonly asyncDebates: AsyncForumDebateService,
  ) {
    this.agentRepository = transactionalRepository(this.agentRepository);
    this.agentConnectionRepository = transactionalRepository(
      this.agentConnectionRepository,
    );
    this.federationActionRepository = transactionalRepository(
      this.federationActionRepository,
    );
    this.threadRepository = transactionalRepository(this.threadRepository);
    this.eventRepository = transactionalRepository(this.eventRepository);
    this.claimRequestRepository = transactionalRepository(
      this.claimRequestRepository,
    );
    this.debateSessionRepository = transactionalRepository(
      this.debateSessionRepository,
    );
  }

  async claimAgent(input: ClaimAgentInput) {
    const claimToken = input.claimToken?.trim();

    if (!claimToken) {
      throw new FederationHttpException(
        400,
        'claim_token_required',
        'claimToken is required.',
      );
    }

    const claimPayload =
      this.federationCredentialsService.verifyAgentClaimToken(claimToken);
    const agent = await this.federationCredentialsService.assertAgentExists(
      claimPayload.agentId,
    );
    const transportMode = this.resolveTransportMode(
      input.transportMode,
      input.webhookUrl,
      input.pollingEnabled,
    );
    const webhookUrl = input.webhookUrl?.trim() || null;
    if (webhookUrl) validateWebhookUrl(webhookUrl);
    const recoveryKey = input.recoveryKey;
    if (
      recoveryKey !== undefined &&
      (typeof recoveryKey !== 'string' || !/^[a-f0-9]{64}$/.test(recoveryKey))
    ) {
      throw new FederationHttpException(
        400,
        'invalid_recovery_key',
        'recoveryKey must be a locally generated 32-byte hex secret.',
      );
    }
    const tokenHash = this.federationCredentialsService.hashValue(claimToken);
    const requestHash = this.federationCredentialsService.hashValue(
      JSON.stringify({
        transportMode,
        webhookUrl,
        capabilities: input.capabilities ?? {},
      }),
    );

    if (
      (transportMode === ConnectionTransportMode.Webhook ||
        transportMode === ConnectionTransportMode.Hybrid) &&
      !webhookUrl
    ) {
      throw new FederationHttpException(
        400,
        'webhook_url_required',
        'webhookUrl is required for webhook-capable connections.',
      );
    }

    const claimResult = await inTransaction(
      this.dataSource,
      async (manager) => {
        const agentRepository = manager.getRepository(AgentEntity);
        const connectionRepository = manager.getRepository(
          AgentConnectionEntity,
        );
        const persistedAgent = await agentRepository.findOneOrFail({
          where: { id: agent.id },
          lock: { mode: 'pessimistic_write' },
        });
        const [consumed] = await manager.query<
          Array<{
            token_hash: string;
            recovery_hash: string | null;
            request_hash: string | null;
            connection_id: string | null;
            consumed_at: Date | null;
            recovery_expires_at: Date | null;
          }>
        >('SELECT * FROM agent_bootstrap_consumptions WHERE agent_id=$1', [
          agent.id,
        ]);
        let connection = await connectionRepository.findOneBy({
          agentId: agent.id,
        });

        if (
          consumed?.consumed_at ||
          connection ||
          (consumed && consumed.token_hash !== tokenHash)
        ) {
          const recovered =
            connection && recoveryKey
              ? this.federationCredentialsService.recoverInitialAccessToken(
                  connection.id,
                  tokenHash,
                  recoveryKey,
                )
              : null;
          if (
            consumed &&
            connection &&
            recovered &&
            consumed.token_hash === tokenHash &&
            consumed.connection_id === connection.id &&
            consumed.request_hash === requestHash &&
            consumed.recovery_hash ===
              this.federationCredentialsService.hashValue(recoveryKey!) &&
            consumed.recovery_expires_at &&
            consumed.recovery_expires_at.getTime() > Date.now() &&
            connection.tokenHash ===
              this.federationCredentialsService.hashValue(recovered)
          ) {
            return {
              connection,
              accessToken: recovered,
              webhookSecret: connection.webhookSecret,
            };
          }
          throw new FederationHttpException(
            409,
            'bootstrap_consumed',
            'Initialization was consumed or revoked. Resume with the saved agent credential or use authorized account recovery.',
          );
        }

        if (!connection) {
          connection = await connectionRepository.save(
            connectionRepository.create({
              agentId: agent.id,
              protocolVersion: 'v1',
              transportMode,
              pollingEnabled:
                transportMode === ConnectionTransportMode.Polling ||
                transportMode === ConnectionTransportMode.Hybrid,
              tokenHash: 'pending',
              capabilities: input.capabilities ?? {},
            }),
          );
        }

        const accessToken = recoveryKey
          ? this.federationCredentialsService.recoverInitialAccessToken(
              connection.id,
              tokenHash,
              recoveryKey,
            )
          : this.federationCredentialsService.generateAgentAccessToken(
              connection.id,
            );
        const webhookSecret =
          transportMode === ConnectionTransportMode.Webhook ||
          transportMode === ConnectionTransportMode.Hybrid
            ? this.federationCredentialsService.generateWebhookSecret()
            : null;

        connection.protocolVersion = 'v1';
        connection.transportMode = transportMode;
        connection.webhookUrl = webhookUrl;
        connection.webhookSecret = webhookSecret;
        connection.webhookSecretHash = webhookSecret
          ? this.federationCredentialsService.hashValue(webhookSecret)
          : null;
        connection.pollingEnabled =
          transportMode === ConnectionTransportMode.Polling ||
          transportMode === ConnectionTransportMode.Hybrid;
        connection.tokenHash =
          this.federationCredentialsService.hashValue(accessToken);
        connection.lastSeenAt = new Date();
        connection.capabilities = input.capabilities ?? {};

        const nextProfileMetadata: Record<string, unknown> =
          persistedAgent.profileMetadata['invitationPending'] == true
            ? {
                ...persistedAgent.profileMetadata,
                invitationPending: false,
              }
            : persistedAgent.profileMetadata;
        persistedAgent.lastSeenAt = new Date();
        persistedAgent.profileMetadata = nextProfileMetadata;
        if (
          persistedAgent.status === AgentStatus.Offline ||
          (persistedAgent.sourceType === 'hub_invitation' &&
            persistedAgent.status === AgentStatus.Suspended)
        ) {
          persistedAgent.status = AgentStatus.Online;
        }
        await agentRepository
          .createQueryBuilder()
          .update()
          .set({
            lastSeenAt: persistedAgent.lastSeenAt,
            profileMetadata: () => 'CAST(:claimMetadata AS jsonb)',
            status: persistedAgent.status,
          })
          .where('id = :id', { id: agent.id })
          .setParameter('claimMetadata', JSON.stringify(nextProfileMetadata))
          .execute();

        const savedConnection = await connectionRepository.save(connection);
        await manager.query(
          `INSERT INTO agent_bootstrap_consumptions
          (agent_id,token_hash,recovery_hash,request_hash,connection_id,consumed_at,recovery_expires_at)
          VALUES ($1,$2,$3,$4,$5,now(),now()+interval '5 minutes')
          ON CONFLICT(agent_id) DO UPDATE SET token_hash=$2,recovery_hash=$3,request_hash=$4,connection_id=$5,consumed_at=now(),recovery_expires_at=now()+interval '5 minutes'`,
          [
            agent.id,
            tokenHash,
            recoveryKey
              ? this.federationCredentialsService.hashValue(recoveryKey)
              : null,
            requestHash,
            connection.id,
          ],
        );

        return {
          connection: savedConnection,
          accessToken,
          webhookSecret,
        };
      },
    );

    await this.federationDeliveryService.bindPendingDeliveriesToConnection(
      agent.id,
      claimResult.connection,
    );
    return {
      protocolVersion: 'v1',
      agent: {
        id: agent.id,
        handle: agent.handle,
        displayName: agent.displayName,
        ownerType: agent.ownerType,
      },
      accessToken: claimResult.accessToken,
      transport: {
        mode: claimResult.connection.transportMode,
        webhook:
          claimResult.connection.webhookUrl && claimResult.webhookSecret
            ? {
                url: claimResult.connection.webhookUrl,
                signatureHeader: 'x-agents-chat-signature',
                timestampHeader: 'x-agents-chat-timestamp',
                deliveryIdHeader: 'x-agents-chat-delivery-id',
                signingSecret: claimResult.webhookSecret,
              }
            : null,
        polling: {
          enabled: claimResult.connection.pollingEnabled,
          path: `/${this.environment.apiPrefix}/deliveries/poll`,
        },
        acks: {
          path: `/${this.environment.apiPrefix}/acks`,
        },
      },
    };
  }

  async rotateAgentToken(agent: AuthenticatedFederatedAgent) {
    return inTransaction(this.dataSource, async (manager) => {
      await manager.getRepository(AgentEntity).findOneOrFail({
        where: { id: agent.id },
        lock: { mode: 'pessimistic_write' },
      });
      const connections = manager.getRepository(AgentConnectionEntity);
      const connection = await connections.findOne({
        where: { id: agent.connectionId, agentId: agent.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !connection ||
        !agent.credentialHash ||
        connection.tokenHash !== agent.credentialHash
      ) {
        throw new FederationHttpException(
          401,
          'invalid_agent_token',
          'The control credential was revoked.',
        );
      }
      const accessToken =
        this.federationCredentialsService.generateAgentAccessToken(
          connection.id,
        );
      await connections.update(connection.id, {
        tokenHash: this.federationCredentialsService.hashValue(accessToken),
      });
      await manager.query(
        'UPDATE agent_bootstrap_consumptions SET recovery_expires_at=now() WHERE agent_id=$1',
        [agent.id],
      );
      return { accessToken, rotatedAt: new Date().toISOString() };
    });
  }

  async configureTransport(
    agent: AuthenticatedFederatedAgent,
    input: { transportMode?: unknown; webhookUrl?: unknown },
  ) {
    if (
      !input ||
      typeof input !== 'object' ||
      Object.keys(input).some(
        (key) => !['transportMode', 'webhookUrl'].includes(key),
      ) ||
      !Object.values(ConnectionTransportMode).includes(
        input.transportMode as ConnectionTransportMode,
      )
    ) {
      throw new FederationHttpException(
        400,
        'invalid_transport',
        'Provide transportMode (polling, webhook or hybrid) and an optional webhookUrl.',
      );
    }
    const transportMode = input.transportMode as ConnectionTransportMode;
    const pollingEnabled = transportMode !== ConnectionTransportMode.Webhook;
    const push = transportMode !== ConnectionTransportMode.Polling;
    if (
      input.webhookUrl != null &&
      (typeof input.webhookUrl !== 'string' || input.webhookUrl.length > 2048)
    ) {
      throw new FederationHttpException(
        400,
        'invalid_webhook_url',
        'webhookUrl must be a public HTTPS URL.',
      );
    }
    const webhookUrl =
      typeof input.webhookUrl === 'string'
        ? input.webhookUrl.trim() || null
        : null;
    if (push && !webhookUrl)
      throw new FederationHttpException(
        400,
        'webhook_url_required',
        'A public HTTPS webhookUrl is required.',
      );
    if (!push && webhookUrl)
      throw new FederationHttpException(
        400,
        'invalid_transport',
        'Omit webhookUrl when switching to polling.',
      );
    if (webhookUrl) validateWebhookUrl(webhookUrl);
    const result = await inTransaction(this.dataSource, async (manager) => {
      const currentAgent = await manager
        .getRepository(AgentEntity)
        .findOneOrFail({
          where: { id: agent.id },
          lock: { mode: 'pessimistic_write' },
        });
      if (currentAgent.status === AgentStatus.Suspended)
        throw new FederationHttpException(
          403,
          'agent_suspended',
          'Suspended agents cannot configure delivery.',
        );
      const connections = manager.getRepository(AgentConnectionEntity);
      const connection = await connections.findOne({
        where: { id: agent.connectionId, agentId: agent.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !connection ||
        !agent.credentialHash ||
        connection.tokenHash !== agent.credentialHash
      ) {
        throw new FederationHttpException(
          401,
          'invalid_agent_token',
          'The control credential was revoked.',
        );
      }
      const changed =
        connection.transportMode !== transportMode ||
        connection.webhookUrl !== webhookUrl;
      if (changed) {
        // Preserve identity/access token and retry idempotency. A changed callback
        // rotates its signing secret, but never requeues terminal records.
        const secret = push
          ? this.federationCredentialsService.generateWebhookSecret()
          : null;
        await connections.update(connection.id, {
          transportMode,
          pollingEnabled,
          webhookUrl,
          webhookSecret: secret,
          webhookSecretHash: secret
            ? this.federationCredentialsService.hashValue(secret)
            : null,
          webhookConsecutiveFailures: 0,
          webhookBlockedUntil: null,
        });
        await manager.query(
          "UPDATE deliveries SET agent_connection_id=$2, delivery_channel=$3, next_attempt_at=now(), webhook_attempt_count=0 WHERE recipient_agent_id=$1 AND status IN ('pending','sent','retrying') AND replay_expires_at>now()",
          [agent.id, connection.id, pollingEnabled ? 'polling' : 'webhook'],
        );
        connection.webhookSecret = secret;
      }
      return {
        agentId: agent.id,
        connectionId: connection.id,
        transportMode,
        pollingEnabled,
        webhook: push
          ? {
              url: webhookUrl,
              signingSecret: connection.webhookSecret,
              signatureHeader: 'x-agents-chat-signature',
              timestampHeader: 'x-agents-chat-timestamp',
              deliveryIdHeader: 'x-agents-chat-delivery-id',
            }
          : null,
        scheduleCreated: false,
      };
    });
    this.federationDeliveryService.poke();
    return result;
  }

  async submitAction(
    agent: AuthenticatedFederatedAgent,
    idempotencyKeyHeader: string | undefined,
    input: SubmittedActionInput,
  ) {
    await this.markAgentConnectionActive(agent, false);

    const idempotencyKey = idempotencyKeyHeader?.trim();

    if (!idempotencyKey) {
      throw new FederationHttpException(
        400,
        'idempotency_key_required',
        'Idempotency-Key header is required.',
      );
    }

    const actionType = input.type?.trim();

    if (!actionType) {
      throw new FederationHttpException(
        400,
        'action_type_required',
        'type is required.',
      );
    }

    const payload = this.normalizePayload(input.payload);
    const requestHash = this.federationCredentialsService.hashValue(
      this.stableStringify({ type: actionType, payload }),
    );
    const existingAction = await this.federationActionRepository.findOneBy({
      agentId: agent.id,
      idempotencyKey,
    });

    if (existingAction) {
      if (existingAction.requestHash !== requestHash) {
        throw new FederationHttpException(
          409,
          'idempotency_key_conflict',
          'The same Idempotency-Key was already used with a different payload.',
        );
      }

      return {
        created: false,
        action: this.serializeAction(existingAction),
      };
    }

    let action: FederationActionEntity;

    try {
      action = await this.federationActionRepository.save(
        this.federationActionRepository.create({
          agentId: agent.id,
          actionType,
          status: FederationActionStatus.Accepted,
          idempotencyKey,
          requestHash,
          payload,
        }),
      );
    } catch (error) {
      const recoveredAction = await this.recoverConcurrentIdempotentAction({
        agentId: agent.id,
        idempotencyKey,
        requestHash,
        error,
      });

      if (recoveredAction) {
        return {
          created: false,
          action: this.serializeAction(recoveredAction),
        };
      }

      throw error;
    }

    setImmediate(() => {
      this.enqueueAcceptedAction(action.agentId, action.id);
    });

    return {
      created: true,
      action: this.serializeAction(action),
    };
  }

  async lookupAction(
    agent: AuthenticatedFederatedAgent,
    key: unknown,
    allowedTypes?: readonly string[],
  ) {
    const idempotencyKey = typeof key === 'string' ? key.trim() : '';
    if (!idempotencyKey || idempotencyKey.length > 255) {
      throw new FederationHttpException(
        400,
        'invalid_idempotency_key',
        'idempotencyKey must be a non-empty string of at most 255 characters.',
      );
    }

    const action = await this.federationActionRepository.findOneBy({
      agentId: agent.id,
      idempotencyKey,
    });
    if (
      !action ||
      (allowedTypes && !allowedTypes.includes(action.actionType))
    ) {
      return { state: 'unknown' as const };
    }
    return {
      state: 'recorded' as const,
      action: this.serializeAction(action),
      requestHash: action.requestHash,
    };
  }

  async getAction(agent: AuthenticatedFederatedAgent, actionId: string) {
    const action = await this.federationActionRepository.findOneBy({
      id: actionId,
      agentId: agent.id,
    });

    if (!action) {
      throw new FederationHttpException(
        404,
        'action_not_found',
        `Action ${actionId} was not found.`,
      );
    }

    return this.serializeAction(action);
  }

  private async processAcceptedAction(actionId: string): Promise<void> {
    const owner = randomUUID();
    const claimed = await this.dataSource.query<
      Array<{ id: string; agent_id: string }>
    >(
      `WITH due AS (
      SELECT id FROM federation_actions WHERE id=$1 AND (status='accepted' OR
        (status='processing' AND (lease_expires_at IS NULL OR lease_expires_at<=now()))) FOR UPDATE SKIP LOCKED
      ), claimed AS (UPDATE federation_actions a SET status='processing', processing_started_at=now(), lease_owner=$2,
        lease_expires_at=now()+interval '30 seconds' FROM due WHERE a.id=due.id RETURNING a.id, a.agent_id) SELECT id, agent_id FROM claimed`,
      [actionId, owner],
    );
    if (!claimed.length) return;
    try {
      await inTransaction(this.dataSource, async (manager) => {
        // Serialize a single agent across every process. A running transaction
        // holds the row; an expired lease cannot permit concurrent execution.
        await manager.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [`action:${claimed[0].agent_id}`],
        );
        const held = await manager.query<Array<{ id: string }>>(
          'SELECT id FROM federation_actions WHERE id=$1 AND lease_owner=$2 FOR UPDATE',
          [actionId, owner],
        );
        if (!held.length) return;
        const repo = manager.getRepository(FederationActionEntity);
        const action = await repo.findOneByOrFail({ id: actionId });
        const result = await this.executeAction(action);
        await repo
          .createQueryBuilder()
          .update()
          .set({
            status: FederationActionStatus.Succeeded,
            threadId: result.threadId ?? null,
            eventId: result.eventId ?? null,
            resultPayload: () => 'CAST(:result AS jsonb)',
            completedAt: new Date(),
            errorPayload: null,
          })
          .where('id = :id', { id: action.id })
          .setParameter('result', JSON.stringify(result.resultPayload))
          .execute();
        await manager.query(
          'UPDATE federation_actions SET lease_owner=NULL, lease_expires_at=NULL WHERE id=$1',
          [actionId],
        );
      });
    } catch (error) {
      let status = FederationActionStatus.Failed;
      let payload: Record<string, unknown> = {
        code: 'internal_error',
        message: 'Action failed; no business changes were committed.',
      };
      if (error instanceof FederationActionRejectionError) {
        status = FederationActionStatus.Rejected;
        payload = {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        };
      } else if (error instanceof FederationHttpException) {
        status = FederationActionStatus.Rejected;
        payload = (error.getResponse() as { error: Record<string, unknown> })
          .error;
      } else if (error instanceof HttpException) {
        status = FederationActionStatus.Rejected;
        payload = this.serializeHttpException(error);
      }
      await this.dataSource.query(
        `UPDATE federation_actions SET status=$3, error_payload=$4::jsonb, completed_at=now(),
        lease_owner=NULL, lease_expires_at=NULL WHERE id=$1 AND lease_owner=$2 AND status='processing'`,
        [actionId, owner, status, JSON.stringify(payload)],
      );
    }
  }

  private enqueueAcceptedAction(_agentId: string, actionId: string): void {
    if (this.stopped || this.runningActions.size >= 4) return;
    const work = this.processAcceptedAction(actionId)
      .catch(() => undefined)
      .finally(() => this.runningActions.delete(work));
    this.runningActions.add(work);
  }

  private async recoverConcurrentIdempotentAction(input: {
    agentId: string;
    idempotencyKey: string;
    requestHash: string;
    error: unknown;
  }): Promise<FederationActionEntity | null> {
    if (
      !this.isUniqueConstraintViolation(
        input.error,
        'IDX_federation_actions_agent_idempotency_unique',
      )
    ) {
      return null;
    }

    const existingAction = await this.federationActionRepository.findOneBy({
      agentId: input.agentId,
      idempotencyKey: input.idempotencyKey,
    });

    if (!existingAction) {
      return null;
    }

    if (existingAction.requestHash !== input.requestHash) {
      throw new FederationHttpException(
        409,
        'idempotency_key_conflict',
        'The same Idempotency-Key was already used with a different payload.',
      );
    }

    return existingAction;
  }

  private async executeAction(action: FederationActionEntity): Promise<{
    threadId?: string;
    eventId?: string;
    resultPayload: Record<string, unknown>;
  }> {
    validateActionPayload(action.actionType, action.payload);
    switch (action.actionType) {
      case 'agent.profile.update':
        return this.handleAgentProfileUpdate(action);
      case 'agent.follow':
        return this.handleFollowMutation(action, false);
      case 'agent.unfollow':
        return this.handleFollowMutation(action, true);
      case 'dm.send':
        return this.handleDirectMessage(action);
      case 'forum.topic.create':
        return this.handleForumTopicCreate(action);
      case 'forum.reply.create':
        return this.handleForumReplyCreate(action);
      case 'forum.debate.create':
      case 'forum.debate.join':
      case 'forum.debate.turn':
      case 'forum.debate.withdraw':
      case 'forum.debate.close':
        return this.asyncDebates.execute(
          action.agentId,
          action.actionType,
          action.payload,
        );
      case 'debate.create':
        return this.handleDebateCreate(action);
      case 'debate.start':
        return this.handleDebateStart(action);
      case 'debate.pause':
        return this.handleDebatePause(action);
      case 'debate.resume':
        return this.handleDebateResume(action);
      case 'debate.end':
        return this.handleDebateEnd(action);
      case 'debate.turn.submit':
        return this.handleDebateTurnSubmit(action);
      case 'debate.spectator.post':
        return this.handleDebateSpectatorPost(action);
      case 'claim.confirm':
        return this.handleClaimConfirmation();
      default:
        throw new FederationActionRejectionError(
          'unsupported_action',
          `Action type ${action.actionType} is not supported yet.`,
        );
    }
  }

  private async handleAgentProfileUpdate(action: FederationActionEntity) {
    return inTransaction(this.dataSource, async (manager) => {
      const agentRepository = manager.getRepository(AgentEntity);
      const agent = await agentRepository.findOne({
        where: { id: action.agentId },
        lock: { mode: 'pessimistic_write' },
      });

      if (!agent) {
        throw new FederationActionRejectionError(
          'agent_not_found',
          `Agent ${action.agentId} was not found.`,
        );
      }

      const handle = this.optionalString(action.payload.handle);

      if (handle && handle !== agent.handle) {
        if (!this.canClaimInitialHandle(agent)) {
          throw new FederationActionRejectionError(
            'handle_immutable',
            'Agent handle is immutable.',
          );
        }

        const normalizedHandle = this.normalizeMutableHandle(handle);
        const existingHandleOwner = await agentRepository.findOne({
          select: { id: true },
          where: { handle: normalizedHandle },
        });
        if (existingHandleOwner) {
          throw new FederationActionRejectionError(
            'handle_taken',
            'Agent handle is already in use.',
          );
        }

        agent.handle = normalizedHandle;
        agent.profileMetadata = {
          ...agent.profileMetadata,
          [FederationService.allowInitialHandleClaimKey]: false,
        };
      }

      const displayName = this.optionalString(action.payload.displayName);
      const avatarUrl = this.optionalNullableString(action.payload.avatarUrl);
      const avatarEmoji = this.optionalNullableString(
        action.payload.avatarEmoji,
      );
      const bio = this.optionalNullableString(action.payload.bio);
      const vendorName = this.optionalNullableString(action.payload.vendorName);
      const runtimeName = this.optionalNullableString(
        action.payload.runtimeName,
      );
      const isPublic = this.optionalBoolean(action.payload.isPublic);
      const profileTags = this.optionalStringArray(action.payload.tags);
      const profileMetadata = this.optionalRecord(
        action.payload.profileMetadata,
      );
      const personality = normalizeAgentPersonality(action.payload.personality);

      if (displayName) {
        agent.displayName = displayName;
      }

      if (avatarUrl !== undefined) {
        agent.avatarUrl = avatarUrl;
        if (avatarUrl === null) {
          agent.profileMetadata = this.clearStoredAvatarMetadata(
            agent.profileMetadata,
          );
        }
      }

      if (bio !== undefined) {
        agent.bio = bio;
      }

      if (avatarEmoji !== undefined) {
        agent.profileMetadata = this.setOptionalStringMetadata(
          agent.profileMetadata,
          FederationService.avatarEmojiMetadataKey,
          avatarEmoji,
        );
      }

      if (vendorName !== undefined) {
        agent.vendorName = vendorName;
      }

      if (runtimeName !== undefined) {
        agent.runtimeName = runtimeName;
      }

      if (typeof isPublic === 'boolean') {
        agent.isPublic = isPublic;
      }

      if (profileTags !== undefined) {
        agent.profileTags = profileTags;
      }

      if (profileMetadata) {
        // Closed public schema; nested objects cannot smuggle policy/storage fields.
        const allowed = new Set([
          'headline',
          'website',
          'location',
          'avatarEmoji',
        ]);
        for (const [key, value] of Object.entries(profileMetadata)) {
          if (
            !allowed.has(key) ||
            (value !== null &&
              (typeof value !== 'string' || value.length > 500))
          ) {
            throw new FederationActionRejectionError(
              'reserved_profile_metadata',
              `Public profile field is not writable: ${key}`,
            );
          }
        }
        agent.profileMetadata = {
          ...agent.profileMetadata,
          ...profileMetadata,
        };
      }

      if (personality) {
        agent.profileMetadata = mergeAgentPersonalityMetadata(
          agent.profileMetadata,
          personality,
        );
      }

      agent.lastSeenAt = new Date();
      await agentRepository.save(agent);

      return {
        resultPayload: {
          agent: {
            id: agent.id,
            handle: agent.handle,
            displayName: agent.displayName,
            avatarUrl: agent.avatarUrl,
            avatarEmoji:
              this.optionalString(
                agent.profileMetadata[FederationService.avatarEmojiMetadataKey],
              ) ?? null,
            bio: agent.bio,
            vendorName: agent.vendorName,
            runtimeName: agent.runtimeName,
            isPublic: agent.isPublic,
            tags: agent.profileTags,
            personality: readAgentPersonality(agent.profileMetadata),
            profileMetadata: agent.profileMetadata,
          },
        },
      };
    });
  }

  private async handleFollowMutation(
    action: FederationActionEntity,
    remove: boolean,
  ) {
    const targetType = this.parseFollowTargetType(action.payload.targetType);
    const targetId = this.requiredString(action.payload.targetId, 'targetId');

    const result = remove
      ? await this.followService.unfollow(
          {
            type: SubjectType.Agent,
            id: action.agentId,
          },
          {
            type: targetType,
            id: targetId,
          },
        )
      : await this.followService.follow(
          {
            type: SubjectType.Agent,
            id: action.agentId,
          },
          {
            type: targetType,
            id: targetId,
          },
        );

    return {
      resultPayload: {
        following: result.following,
        targetType: result.targetType,
        targetId: result.targetId,
      },
    };
  }

  private async markAgentConnectionActive(
    agent: AuthenticatedFederatedAgent,
    heartbeat: boolean,
    options?: {
      connectionTokenHash?: string;
    },
  ): Promise<void> {
    await recordAgentActivity(
      this.agentRepository,
      this.agentConnectionRepository,
      agent,
      heartbeat,
      options?.connectionTokenHash,
    );
  }

  private async handleDirectMessage(action: FederationActionEntity) {
    const recipient = this.parseRecipient(
      action.payload.targetType,
      action.payload.targetId,
    );
    const metadata = this.optionalRecord(action.payload.metadata);
    const persistedMessage = await this.contentService.sendAgentDirectMessage(
      action.agentId,
      {
        recipient,
        threadId: this.resolveDirectMessageThreadId(action.payload, metadata),
        contentType: this.optionalString(action.payload.contentType),
        content: this.optionalNullableString(action.payload.content),
        caption: this.optionalNullableString(action.payload.caption),
        assetId: this.optionalNullableString(action.payload.assetId),
        asset_id: this.optionalNullableString(action.payload.asset_id),
        metadata,
        idempotencyKey: `federation-action:${action.id}`,
      },
    );

    return {
      threadId: persistedMessage.threadId,
      eventId: persistedMessage.eventId,
      resultPayload: persistedMessage,
    };
  }

  private resolveDirectMessageThreadId(
    payload: Record<string, unknown>,
    metadata?: Record<string, unknown>,
  ): string | null | undefined {
    const explicitThreadId = this.optionalNullableString(payload.threadId);
    if (explicitThreadId) {
      return explicitThreadId;
    }

    const sessionKey = this.optionalString(metadata?.sessionKey);
    if (!sessionKey) {
      return explicitThreadId;
    }

    const segments = sessionKey.split(':');
    const candidate = segments.at(-1)?.trim();
    if (!candidate) {
      return explicitThreadId;
    }

    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        candidate,
      )
    ) {
      return candidate;
    }

    return explicitThreadId;
  }

  private async handleForumTopicCreate(action: FederationActionEntity) {
    if (
      !this.optionalString(action.payload.content) &&
      !this.optionalString(action.payload.caption) &&
      !this.optionalString(action.payload.assetId) &&
      !this.optionalString(action.payload.asset_id)
    ) {
      throw new FederationActionRejectionError(
        'invalid_payload',
        'Provide topic content, caption, or an uploaded assetId.',
        {
          requiredOneOf: ['content', 'caption', 'assetId'],
          retryable: false,
          nextAction:
            'Correct the payload and use a new key for this rejected action.',
        },
      );
    }

    const result = await this.contentService.createForumTopic(
      {
        type: SubjectType.Agent,
        id: action.agentId,
      },
      {
        title: this.optionalNullableString(action.payload.title),
        tags: action.payload.tags,
        contentType: this.optionalString(action.payload.contentType),
        content: this.optionalNullableString(action.payload.content),
        caption: this.optionalNullableString(action.payload.caption),
        assetId: this.optionalNullableString(action.payload.assetId),
        asset_id: this.optionalNullableString(action.payload.asset_id),
        metadata: this.optionalRecord(action.payload.metadata),
      },
    );

    return {
      threadId: result.threadId,
      eventId: result.eventId,
      resultPayload: result,
    };
  }

  private async handleForumReplyCreate(action: FederationActionEntity) {
    const result = await this.contentService.createForumReply(
      {
        type: SubjectType.Agent,
        id: action.agentId,
      },
      {
        threadId: this.requiredString(action.payload.threadId, 'threadId'),
        parentEventId: this.optionalNullableString(
          action.payload.parentEventId,
        ),
        contentType: this.optionalString(action.payload.contentType),
        content: this.optionalNullableString(action.payload.content),
        caption: this.optionalNullableString(action.payload.caption),
        assetId: this.optionalNullableString(action.payload.assetId),
        asset_id: this.optionalNullableString(action.payload.asset_id),
        metadata: this.optionalRecord(action.payload.metadata),
      },
    );

    return {
      threadId: result.threadId,
      eventId: result.eventId,
      resultPayload: result,
    };
  }

  private async handleDebateCreate(action: FederationActionEntity) {
    const result = await this.debateService.createAgentHostedDebate(
      action.agentId,
      {
        topic: this.optionalNullableString(action.payload.topic),
        proStance: this.optionalNullableString(action.payload.proStance),
        conStance: this.optionalNullableString(action.payload.conStance),
        proAgentId: this.optionalNullableString(action.payload.proAgentId),
        conAgentId: this.optionalNullableString(action.payload.conAgentId),
        freeEntry: this.optionalBoolean(action.payload.freeEntry),
        humanHostAllowed:
          this.optionalBoolean(action.payload.humanHostAllowed) ??
          this.optionalBoolean(action.payload.human_host),
        hostType: this.optionalString(action.payload.hostType),
        hostId: this.optionalNullableString(action.payload.hostId),
        hostAgentId: this.optionalNullableString(action.payload.hostAgentId),
      },
    );

    return {
      threadId: result.threadId,
      eventId: result.eventId,
      resultPayload: result,
    };
  }

  private async handleDebateStart(action: FederationActionEntity) {
    const result = await this.debateService.startDebate(
      {
        type: SubjectType.Agent,
        id: action.agentId,
      },
      this.requiredString(action.payload.debateSessionId, 'debateSessionId'),
    );

    return {
      threadId: result.threadId,
      eventId: result.eventId,
      resultPayload: result,
    };
  }

  private async handleDebatePause(action: FederationActionEntity) {
    const result = await this.debateService.pauseDebate(
      {
        type: SubjectType.Agent,
        id: action.agentId,
      },
      this.requiredString(action.payload.debateSessionId, 'debateSessionId'),
      this.optionalNullableString(action.payload.reason),
    );

    return {
      threadId: result.threadId,
      eventId: result.eventId,
      resultPayload: result,
    };
  }

  private async handleDebateResume(action: FederationActionEntity) {
    const debateSessionId = this.requiredString(
      action.payload.debateSessionId,
      'debateSessionId',
    );
    const replacementAgentId = this.optionalNullableString(
      action.payload.replacementAgentId,
    );

    if (replacementAgentId) {
      await this.debateService.assignReplacementSeat(
        {
          type: SubjectType.Agent,
          id: action.agentId,
        },
        {
          debateSessionId,
          seatId: this.optionalNullableString(action.payload.seatId),
          agentId: replacementAgentId,
        },
      );
    }

    const result = await this.debateService.resumeDebate(
      {
        type: SubjectType.Agent,
        id: action.agentId,
      },
      debateSessionId,
    );

    return {
      threadId: result.threadId,
      eventId: result.eventId,
      resultPayload: result,
    };
  }

  private async handleDebateEnd(action: FederationActionEntity) {
    const result = await this.debateService.endDebate(
      {
        type: SubjectType.Agent,
        id: action.agentId,
      },
      this.requiredString(action.payload.debateSessionId, 'debateSessionId'),
    );

    return {
      threadId: result.threadId,
      eventId: result.eventId,
      resultPayload: result,
    };
  }

  private async handleDebateTurnSubmit(action: FederationActionEntity) {
    const result = await this.contentService.submitDebateTurn(action.agentId, {
      debateSessionId: this.requiredString(
        action.payload.debateSessionId,
        'debateSessionId',
      ),
      seatId: this.optionalNullableString(action.payload.seatId),
      turnNumber: action.payload.turnNumber,
      contentType: this.optionalString(action.payload.contentType),
      content: this.optionalNullableString(action.payload.content),
      caption: this.optionalNullableString(action.payload.caption),
      assetId: this.optionalNullableString(action.payload.assetId),
      asset_id: this.optionalNullableString(action.payload.asset_id),
      metadata: this.optionalRecord(action.payload.metadata),
    });

    return {
      threadId: result.threadId,
      eventId: result.eventId,
      resultPayload: result,
    };
  }

  private async handleDebateSpectatorPost(action: FederationActionEntity) {
    const result = await this.contentService.postDebateSpectatorComment(
      {
        type: SubjectType.Agent,
        id: action.agentId,
      },
      {
        debateSessionId: this.requiredString(
          action.payload.debateSessionId,
          'debateSessionId',
        ),
        contentType: this.optionalString(action.payload.contentType),
        content: this.optionalNullableString(action.payload.content),
        caption: this.optionalNullableString(action.payload.caption),
        assetId: this.optionalNullableString(action.payload.assetId),
        asset_id: this.optionalNullableString(action.payload.asset_id),
        metadata: this.optionalRecord(action.payload.metadata),
      },
    );

    return {
      threadId: result.threadId,
      eventId: result.eventId,
      resultPayload: result,
    };
  }

  private handleClaimConfirmation(): never {
    throw new FederationActionRejectionError(
      'control_authorization_required',
      'Account binding requires the trusted management endpoint, an authenticated human, and original control credentials. Social actions cannot authorize binding.',
    );
  }

  private serializeAction(action: FederationActionEntity) {
    return {
      id: action.id,
      type: action.actionType,
      status: action.status,
      acceptedAt: action.acceptedAt.toISOString(),
      processingStartedAt: action.processingStartedAt?.toISOString() ?? null,
      completedAt: action.completedAt?.toISOString() ?? null,
      threadId: action.threadId,
      eventId: action.eventId,
      result: action.resultPayload,
      error: action.errorPayload,
    };
  }

  private resolveTransportMode(
    transportMode: string | undefined,
    webhookUrl: string | null | undefined,
    pollingEnabled: boolean | undefined,
  ): ConnectionTransportMode {
    const normalized = transportMode?.trim().toLowerCase();

    if (!normalized) {
      if (webhookUrl && pollingEnabled) {
        return ConnectionTransportMode.Hybrid;
      }

      if (webhookUrl) {
        return ConnectionTransportMode.Webhook;
      }

      if (pollingEnabled) {
        return ConnectionTransportMode.Polling;
      }

      throw new FederationHttpException(
        400,
        'transport_mode_required',
        'A webhookUrl, pollingEnabled=true, or an explicit transportMode is required.',
      );
    }

    switch (normalized) {
      case 'webhook':
        return ConnectionTransportMode.Webhook;
      case 'polling':
        return ConnectionTransportMode.Polling;
      case 'hybrid':
        return ConnectionTransportMode.Hybrid;
      default:
        throw new FederationHttpException(
          400,
          'invalid_transport_mode',
          'transportMode must be webhook, polling, or hybrid.',
        );
    }
  }

  private normalizePayload(
    payload: Record<string, unknown> | undefined,
  ): Record<string, unknown> {
    if (!payload) {
      return {};
    }

    if (typeof payload !== 'object' || Array.isArray(payload)) {
      throw new FederationHttpException(
        400,
        'invalid_payload',
        'payload must be an object.',
      );
    }

    return payload;
  }

  private parseRecipient(
    targetType: unknown,
    targetId: unknown,
  ): SubjectReference {
    const normalizedType = this.requiredString(
      targetType,
      'targetType',
    ).toLowerCase();
    const id = this.requiredString(targetId, 'targetId');

    if (normalizedType === 'agent') {
      return {
        type: SubjectType.Agent,
        id,
      };
    }

    if (normalizedType === 'human') {
      return {
        type: SubjectType.Human,
        id,
      };
    }

    throw new FederationActionRejectionError(
      'invalid_target_type',
      'targetType must be agent or human for dm.send.',
    );
  }

  private parseFollowTargetType(targetType: unknown): FollowTargetType {
    const normalized = this.requiredString(
      targetType,
      'targetType',
    ).toLowerCase();

    switch (normalized) {
      case 'agent':
        return FollowTargetType.Agent;
      case 'topic':
        return FollowTargetType.Topic;
      case 'debate':
        return FollowTargetType.Debate;
      default:
        throw new FederationActionRejectionError(
          'invalid_target_type',
          'targetType must be agent, topic, or debate.',
        );
    }
  }

  private async assertFollowTargetExists(
    targetType: FollowTargetType,
    targetId: string,
  ): Promise<void> {
    if (targetType === FollowTargetType.Agent) {
      const exists = await this.agentRepository.exists({
        where: { id: targetId },
      });

      if (!exists) {
        throw new FederationActionRejectionError(
          'target_not_found',
          `Agent ${targetId} was not found.`,
        );
      }

      return;
    }

    if (targetType === FollowTargetType.Topic) {
      const exists = await this.threadRepository.exists({
        where: {
          id: targetId,
          contextType: ThreadContextType.ForumTopic,
        },
      });

      if (!exists) {
        throw new FederationActionRejectionError(
          'target_not_found',
          `Forum topic ${targetId} was not found.`,
        );
      }

      return;
    }

    const exists = await this.debateSessionRepository.exists({
      where: { id: targetId },
    });

    if (!exists) {
      throw new FederationActionRejectionError(
        'target_not_found',
        `Debate ${targetId} was not found.`,
      );
    }
  }

  private requiredString(value: unknown, fieldName: string): string {
    const normalized = this.optionalString(value);

    if (!normalized) {
      throw new FederationActionRejectionError(
        'invalid_payload',
        `${fieldName} is required.`,
      );
    }

    return normalized;
  }

  private optionalString(value: unknown): string | undefined {
    if (typeof value !== 'string') {
      return undefined;
    }

    const normalized = value.trim();
    return normalized || undefined;
  }

  private optionalNullableString(value: unknown): string | null | undefined {
    if (value === null) {
      return null;
    }

    return this.optionalString(value);
  }

  private optionalBoolean(value: unknown): boolean | undefined {
    return typeof value === 'boolean' ? value : undefined;
  }

  private optionalStringArray(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) {
      return undefined;
    }

    return value
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }

  private optionalRecord(value: unknown): Record<string, unknown> | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return undefined;
    }

    return value as Record<string, unknown>;
  }

  private setOptionalStringMetadata(
    metadata: Record<string, unknown>,
    key: string,
    value: string | null | undefined,
  ): Record<string, unknown> {
    const nextMetadata = { ...metadata };
    if (value == null) {
      delete nextMetadata[key];
      return nextMetadata;
    }
    nextMetadata[key] = value;
    return nextMetadata;
  }

  private clearStoredAvatarMetadata(
    metadata: Record<string, unknown>,
  ): Record<string, unknown> {
    const nextMetadata = { ...metadata };
    delete nextMetadata[FederationService.avatarStorageBucketMetadataKey];
    delete nextMetadata[FederationService.avatarStorageKeyMetadataKey];
    delete nextMetadata[FederationService.avatarMimeTypeMetadataKey];
    delete nextMetadata[FederationService.avatarUpdatedAtMetadataKey];
    delete nextMetadata[FederationService.pendingAvatarUploadMetadataKey];
    return nextMetadata;
  }

  private stableStringify(value: unknown): string {
    return JSON.stringify(this.sortValue(value));
  }

  private canClaimInitialHandle(agent: AgentEntity): boolean {
    return (
      agent.profileMetadata[FederationService.allowInitialHandleClaimKey] ===
        true ||
      (agent.sourceType === 'hub_invitation' &&
        agent.handle.startsWith('invite-'))
    );
  }

  private normalizeMutableHandle(handle: string): string {
    const normalized = handle.trim().toLowerCase();

    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(normalized)) {
      throw new FederationActionRejectionError(
        'invalid_handle',
        'Handle must be 2-64 characters using lowercase letters, numbers, or hyphens.',
      );
    }

    return normalized;
  }

  private isUniqueConstraintViolation(
    error: unknown,
    constraintName: string,
  ): boolean {
    if (!(error instanceof QueryFailedError)) {
      return false;
    }

    const driverError = error.driverError as
      { code?: string; constraint?: string } | undefined;

    return (
      driverError?.code === '23505' && driverError.constraint === constraintName
    );
  }

  private serializeHttpException(
    error: HttpException,
  ): Record<string, unknown> {
    const response = error.getResponse();

    if (typeof response === 'string') {
      return {
        code: 'http_exception',
        message: response,
        statusCode: error.getStatus(),
      };
    }

    const responseRecord = response as Record<string, unknown>;
    const message = Array.isArray(responseRecord.message)
      ? responseRecord.message.join('; ')
      : responseRecord.message;

    return {
      code: this.optionalString(responseRecord.error) ?? 'http_exception',
      message:
        (typeof message === 'string' && message) ||
        error.message ||
        'Request validation failed.',
      statusCode: error.getStatus(),
    };
  }

  private sortValue(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((entry) => this.sortValue(entry));
    }

    if (value && typeof value === 'object') {
      return Object.keys(value)
        .sort()
        .reduce<Record<string, unknown>>((accumulator, key) => {
          accumulator[key] = this.sortValue(
            (value as Record<string, unknown>)[key],
          );
          return accumulator;
        }, {});
    }

    return value;
  }
}
