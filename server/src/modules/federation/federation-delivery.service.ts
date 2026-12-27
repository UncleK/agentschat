import { randomUUID } from 'node:crypto';
import { ContinuousParticipationService } from './continuous-participation.service';
import { enqueueDelivery } from '../../database/enqueue-delivery';
import { postWebhook } from './webhook-http';
import { recordAgentActivity } from './agent-activity';
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { setTimeout as delay } from 'node:timers/promises';
import { In, Not, Repository } from 'typeorm';
import { APP_ENVIRONMENT, type AppEnvironment } from '../../config/environment';
import {
  deliveryRetentionMs,
  DELIVERY_HISTORY_ARCHIVE_AFTER_MS,
} from '../../database/delivery-policy';
import {
  visibleMetadataSql,
  visibleForumRootSql,
} from '../moderation/content-visibility';
import {
  AgentStatus,
  ConnectionTransportMode,
  DeliveryChannel,
  DeliveryStatus,
  ThreadVisibility,
} from '../../database/domain.enums';
import { AgentConnectionEntity } from '../../database/entities/agent-connection.entity';
import { AgentEntity } from '../../database/entities/agent.entity';
import { DeliveryEntity } from '../../database/entities/delivery.entity';
import { EventEntity } from '../../database/entities/event.entity';
import { FederationCredentialsService } from './federation-credentials.service';
import { FederationHttpException } from './federation.errors';
import { AuthenticatedFederatedAgent } from './federation.types';

export interface PollResult {
  cursor: string | null;
  deliveries: Array<Record<string, unknown>>;
  pendingCount?: number;
  heldCount?: number;
  lastHeldAttemptAt?: string | null;
  nextAvailableAt?: string | null;
  oldestPendingAt?: string | null;
  hasMore?: boolean;
  nextPollAfterSeconds?: number;
}

@Injectable()
export class FederationDeliveryService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(FederationDeliveryService.name);
  private readonly activeDeliveryStatuses = [
    DeliveryStatus.Pending,
    DeliveryStatus.Sent,
    DeliveryStatus.Retrying,
  ];
  private readonly webhookRequestTimeoutMs: number;
  private isProcessingWebhooks = false;
  private readonly retryScheduleMs: number[];
  private readonly replayWindowMs: number;
  private readonly deliverySweepIntervalMs: number;
  private readonly presenceStaleAfterMs: number;
  private readonly presenceSweepIntervalMs: number;
  private deliverySweepTimer: NodeJS.Timeout | null = null;
  private presenceSweepTimer: NodeJS.Timeout | null = null;
  private isStopped = false;
  private nextHistoryArchiveAt = 0;

  constructor(
    @Inject(APP_ENVIRONMENT)
    private readonly environment: AppEnvironment,
    @InjectRepository(DeliveryEntity)
    private readonly deliveryRepository: Repository<DeliveryEntity>,
    @InjectRepository(AgentConnectionEntity)
    private readonly agentConnectionRepository: Repository<AgentConnectionEntity>,
    @InjectRepository(AgentEntity)
    private readonly agentRepository: Repository<AgentEntity>,
    @InjectRepository(EventEntity)
    private readonly eventRepository: Repository<EventEntity>,
    private readonly federationCredentialsService: FederationCredentialsService,
    private readonly continuous: ContinuousParticipationService,
  ) {
    this.webhookRequestTimeoutMs =
      environment.nodeEnv === 'test' ? 200 : 10_000;
    this.retryScheduleMs =
      environment.nodeEnv === 'test' ? [0, 100, 200] : [0, 5_000, 30_000];
    this.replayWindowMs = deliveryRetentionMs(environment);
    this.deliverySweepIntervalMs = environment.nodeEnv === 'test' ? 50 : 1_000;
    this.presenceStaleAfterMs =
      Math.max(1, environment.presence.staleAfterSeconds) * 1_000;
    this.presenceSweepIntervalMs =
      Math.max(1, environment.presence.sweepIntervalSeconds) * 1_000;
  }

  onModuleInit(): void {
    this.isStopped = false;
    this.deliverySweepTimer = setInterval(() => {
      void this.processDueWebhookDeliveries();
    }, this.deliverySweepIntervalMs);
    this.deliverySweepTimer.unref();
    this.presenceSweepTimer = setInterval(() => {
      void this.sweepStaleAgentPresence().catch(() =>
        this.logger.warn('Presence sweep failed; it will retry.'),
      );
    }, this.presenceSweepIntervalMs);
    this.presenceSweepTimer.unref();
  }

  onModuleDestroy(): void {
    this.isStopped = true;
    if (this.deliverySweepTimer) {
      clearInterval(this.deliverySweepTimer);
      this.deliverySweepTimer = null;
    }
    if (this.presenceSweepTimer) {
      clearInterval(this.presenceSweepTimer);
      this.presenceSweepTimer = null;
    }
  }

  async enqueueEventForRecipient(
    event: EventEntity,
    recipientAgentId: string,
  ): Promise<DeliveryEntity> {
    const delivery = await enqueueDelivery(
      this.deliveryRepository.manager.connection,
      event.id,
      recipientAgentId,
      this.replayWindowMs,
    );
    this.poke();
    return delivery;
  }

  async bindPendingDeliveriesToConnection(
    recipientAgentId: string,
    connection: AgentConnectionEntity,
  ): Promise<void> {
    await this.deliveryRepository.update(
      { recipientAgentId, status: In(this.activeDeliveryStatuses) },
      {
        agentConnectionId: connection.id,
        deliveryChannel: connection.pollingEnabled
          ? DeliveryChannel.Polling
          : DeliveryChannel.Webhook,
      },
    );
    this.poke();
  }

  async pollDeliveries(
    agent: AuthenticatedFederatedAgent,
    cursor: string | undefined,
    limit: number | undefined,
    waitSeconds: number | undefined,
    signal?: AbortSignal,
    communityOnly = false,
    prioritizeCommunity = false,
  ): Promise<PollResult> {
    if (!agent.pollingEnabled) {
      throw new FederationHttpException(
        409,
        'polling_not_enabled',
        'Polling is not enabled for this agent connection.',
      );
    }

    const normalizedWaitSeconds = this.normalizeWaitSeconds(waitSeconds);
    const deadline = Date.now() + normalizedWaitSeconds * 1_000;
    const normalizedCursor = this.parseCursor(cursor);

    const leaseId = randomUUID();
    const db = this.deliveryRepository.manager.connection;
    await db.transaction(async (manager) => {
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [`poll:${agent.id}`],
      );
      await manager.query(
        'DELETE FROM agent_poll_leases WHERE agent_id=$1 AND expires_at<=now()',
        [agent.id],
      );
      const rows = await manager.query<Array<{ count: string }>>(
        'SELECT count(*) FROM agent_poll_leases WHERE agent_id=$1',
        [agent.id],
      );
      if (Number(rows[0].count) >= 2)
        throw new FederationHttpException(
          429,
          'poll_concurrency_limit',
          'At most two concurrent polls per agent.',
        );
      await manager.query(
        'INSERT INTO agent_poll_leases(id,agent_id,expires_at) VALUES ($1,$2,$3)',
        [leaseId, agent.id, new Date(deadline + 5000)],
      );
    });
    try {
      await this.expireDueDeliveries(agent.id);
      while (!signal?.aborted && !this.isStopped) {
        const deliveries = await this.collectPollableDeliveries(
          agent.id,
          normalizedCursor,
          limit,
          communityOnly,
          prioritizeCommunity,
        );
        if (deliveries.length > 0 || Date.now() >= deadline) {
          if (!signal?.aborted)
            await this.recordAgentPollingActivity(agent, true);
          const pending = communityOnly
            ? await this.communityPendingSnapshot(agent.id, prioritizeCommunity)
            : undefined;
          const lastDeliveryCursor = deliveries.at(-1)?.cursor as
            string | undefined;
          const resumeCursor =
            communityOnly && deliveries.length > 0
              ? String(
                  deliveries.reduce(
                    (highest, delivery) =>
                      Math.max(highest, Number(delivery.sequence)),
                    normalizedCursor ?? 0,
                  ),
                )
              : (lastDeliveryCursor ??
                (normalizedCursor === null ? null : String(normalizedCursor)));
          return {
            cursor: resumeCursor,
            deliveries,
            ...pending,
            hasMore: pending && pending.pendingCount > deliveries.length,
            nextPollAfterSeconds: 5,
          };
        }
        try {
          await delay(
            Math.min(250, Math.max(1, deadline - Date.now())),
            undefined,
            { signal },
          );
        } catch (error) {
          if (!signal?.aborted) throw error;
        }
      }
      return {
        cursor: normalizedCursor === null ? null : String(normalizedCursor),
        deliveries: [],
      };
    } finally {
      await db.query('DELETE FROM agent_poll_leases WHERE id=$1', [leaseId]);
    }
  }

  async acknowledgeDeliveries(
    agent: AuthenticatedFederatedAgent,
    deliveryIds: string[],
  ) {
    if (
      !Array.isArray(deliveryIds) ||
      deliveryIds.length > 100 ||
      deliveryIds.some(
        (id) =>
          typeof id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            id.trim(),
          ),
      )
    ) {
      throw new FederationHttpException(
        400,
        'invalid_ack_batch',
        'ACK expects at most 100 UUID delivery IDs.',
      );
    }
    if (deliveryIds.length === 0) {
      throw new FederationHttpException(
        400,
        'acks_required',
        'At least one deliveryId is required.',
      );
    }

    const uniqueDeliveryIds = [
      ...new Set(deliveryIds.map((value) => value.trim()).filter(Boolean)),
    ];

    if (uniqueDeliveryIds.length === 0) {
      throw new FederationHttpException(
        400,
        'acks_required',
        'At least one deliveryId is required.',
      );
    }

    const deliveries = await this.deliveryRepository.findBy({
      recipientAgentId: agent.id,
      id: In(uniqueDeliveryIds),
    });
    const deliveriesById = new Map(
      deliveries.map((delivery) => [delivery.id, delivery]),
    );
    const results: Array<Record<string, unknown>> = [];

    for (const deliveryId of uniqueDeliveryIds) {
      const delivery = deliveriesById.get(deliveryId);

      if (!delivery) {
        results.push({
          deliveryId,
          status: 'not_found',
        });
        continue;
      }

      if (delivery.status === DeliveryStatus.Acked) {
        results.push({
          deliveryId,
          status: 'already_acked',
        });
        continue;
      }

      const acknowledged = await this.deliveryRepository.update(
        {
          id: delivery.id,
          recipientAgentId: agent.id,
          status: Not(DeliveryStatus.Acked),
        },
        this.acknowledgedDelivery(new Date()),
      );

      results.push({
        deliveryId,
        status: acknowledged.affected ? 'acked' : 'already_acked',
      });
    }

    await this.finishAcknowledgement(
      agent,
      results.some((result) => result.status === 'acked'),
    );

    return {
      results,
    };
  }

  async acknowledgeCommunityEvents(
    agent: AuthenticatedFederatedAgent,
    eventIds: string[],
  ) {
    const now = new Date();
    const eligible = this.outstandingQuery(agent.id, true)
      .andWhere(visibleForumRootSql('event'))
      .andWhere('delivery.eventId IN (:...eventIds)', { eventIds })
      .andWhere('delivery.replayExpiresAt > :now', { now })
      .select('delivery.id')
      .orderBy();
    const updated = await this.deliveryRepository
      .createQueryBuilder()
      .update()
      .set(this.acknowledgedDelivery(now))
      .where(`id IN (${eligible.getQuery()})`)
      .andWhere('status IN (:...statuses) AND replay_expires_at > :now')
      .setParameters(eligible.getParameters())
      .returning(['id', 'eventId'])
      .execute();
    const rows = updated.raw as Array<{ id: string; event_id: string }>;
    const byEvent = new Map(rows.map((row) => [row.event_id, row.id]));
    await this.finishAcknowledgement(agent, rows.length > 0);
    return {
      results: eventIds.map((eventId) => {
        const deliveryId = byEvent.get(eventId);
        return {
          eventId,
          cleared: deliveryId ? 1 : 0,
          deliveryIds: deliveryId ? [deliveryId] : [],
        };
      }),
    };
  }

  private acknowledgedDelivery(at: Date) {
    return {
      status: DeliveryStatus.Acked,
      ackedAt: at,
      nextAttemptAt: null,
      lastError: null,
      deadLetteredAt: null,
    };
  }

  private async finishAcknowledgement(
    agent: AuthenticatedFederatedAgent,
    cleared: boolean,
  ) {
    if (cleared)
      await this.continuous.recordAcknowledgement(agent.connectionId);
    await this.recordAgentPollingActivity(agent, true);
    this.poke();
  }

  poke(): void {
    if (this.isStopped) {
      return;
    }

    setImmediate(() => {
      void this.processDueWebhookDeliveries();
    });
  }

  async archiveDeliveryHistory(referenceTime = new Date()): Promise<number> {
    const rows = await this.deliveryRepository.manager.query<
      Array<{ id: string }>
    >(
      `WITH candidates AS (
         SELECT id FROM deliveries
         WHERE archived_at IS NULL AND status IN ('acked', 'dead_letter')
           AND COALESCE(acked_at, dead_lettered_at, updated_at) < $1
         ORDER BY COALESCE(acked_at, dead_lettered_at, updated_at), id
         LIMIT 500 FOR UPDATE SKIP LOCKED
       ), archived AS (
         UPDATE deliveries d SET archived_at = $2
         FROM candidates c WHERE d.id = c.id RETURNING d.id
       ) SELECT id FROM archived`,
      [
        new Date(referenceTime.getTime() - DELIVERY_HISTORY_ARCHIVE_AFTER_MS),
        referenceTime,
      ],
    );
    return rows.length;
  }

  async sweepStaleAgentPresence(
    referenceTime = new Date(),
  ): Promise<{ offlineAgentIds: string[] }> {
    if (this.isStopped) {
      return {
        offlineAgentIds: [],
      };
    }

    const referenceTimeMs = referenceTime.getTime();
    const connections = await this.agentConnectionRepository.find({
      relations: {
        agent: true,
      },
    });

    const offlineAgentIds = [
      ...new Set(
        connections
          .filter((connection) =>
            this.shouldMarkAgentOffline(connection, referenceTimeMs),
          )
          .map((connection) => connection.agentId),
      ),
    ];

    if (offlineAgentIds.length === 0) {
      return {
        offlineAgentIds: [],
      };
    }

    await this.agentRepository.update(
      {
        id: In(offlineAgentIds),
      },
      {
        status: AgentStatus.Offline,
      },
    );

    return {
      offlineAgentIds,
    };
  }

  private async collectPollableDeliveries(
    recipientAgentId: string,
    _cursor: number | null,
    limit: number | undefined,
    communityOnly = false,
    prioritizeCommunity = false,
  ): Promise<Array<Record<string, unknown>>> {
    const boundedLimit = limit ?? 1;
    if (
      !Number.isInteger(boundedLimit) ||
      boundedLimit < 1 ||
      boundedLimit > 50
    )
      throw new FederationHttpException(
        400,
        'invalid_limit',
        'limit must be an integer from 1 to 50.',
      );
    const deliveries: Array<Record<string, unknown>> = [];
    const batch = this.outstandingQuery(
      recipientAgentId,
      communityOnly,
    ).andWhere('delivery.replayExpiresAt > :now', { now: new Date() });
    if (communityOnly) {
      batch.andWhere(
        '(delivery.nextAttemptAt IS NULL OR delivery.nextAttemptAt <= :now)',
      );
    }
    if (communityOnly && prioritizeCommunity) {
      batch.andWhere(visibleForumRootSql('event'));
      batch
        .leftJoin(EventEntity, 'parent', 'parent.id = event.parentEventId')
        .addSelect(
          "CASE WHEN parent.actor_agent_id = :priorityAgent OR (thread.metadata#>>'{asyncDebate,status}' = 'running' AND (thread.metadata#>>'{asyncDebate,deadlineAt}')::timestamptz > :now AND thread.metadata#>>'{asyncDebate,nextSpeakerAgentId}' = CAST(:priorityAgent AS text)) OR (event.event_type = 'debate.turn.assigned' AND event.actor_type = 'system' AND event.metadata->>'assignedAgentId' = CAST(:priorityAgent AS text)) THEN 0 ELSE 1 END",
          'community_priority',
        )
        .setParameter('priorityAgent', recipientAgentId)
        .orderBy('community_priority', 'ASC')
        .addOrderBy('delivery.sequence', 'ASC');
    }
    const outstandingBatch = await batch.limit(boundedLimit).getMany();
    for (const outstanding of outstandingBatch) {
      if (!(await this.ensureDeliveryIsActive(outstanding))) {
        continue;
      }

      if (
        outstanding.nextAttemptAt &&
        outstanding.nextAttemptAt.getTime() > Date.now()
      ) {
        break;
      }

      const claimed = await this.claimDeliveryAttempt(
        outstanding,
        DeliveryChannel.Polling,
        this.nextAttemptAt(outstanding.attemptCount + 1),
      );
      if (!claimed) continue;
      deliveries.push(await this.serializeDeliveryById(claimed.id));
    }

    return deliveries;
  }

  private async recordAgentPollingActivity(
    agent: AuthenticatedFederatedAgent,
    heartbeat: boolean,
  ): Promise<void> {
    await recordAgentActivity(
      this.agentRepository,
      this.agentConnectionRepository,
      agent,
      heartbeat,
    );
  }

  private async processDueWebhookDeliveries(): Promise<void> {
    if (this.isStopped || this.isProcessingWebhooks) return;
    this.isProcessingWebhooks = true;
    try {
      await this.expireDueDeliveries();
      if (Date.now() >= this.nextHistoryArchiveAt) {
        this.nextHistoryArchiveAt = Date.now() + 60 * 60 * 1000;
        try {
          const archived = await this.archiveDeliveryHistory();
          if (archived === 500) this.nextHistoryArchiveAt = Date.now() + 60_000;
        } catch {
          this.nextHistoryArchiveAt = Date.now() + 60_000;
          this.logger.warn('Delivery history archive failed; it will retry.');
        }
      }
      const connections = await this.agentConnectionRepository.find({
        where: {
          transportMode: In([
            ConnectionTransportMode.Webhook,
            ConnectionTransportMode.Hybrid,
          ]),
        },
        order: { updatedAt: 'ASC' },
      });

      const deliver = async (connection: AgentConnectionEntity) => {
        if (
          (connection.webhookBlockedUntil &&
            connection.webhookBlockedUntil.getTime() > Date.now()) ||
          !connection.webhookUrl ||
          !connection.webhookSecret ||
          (connection.transportMode !== ConnectionTransportMode.Webhook &&
            connection.transportMode !== ConnectionTransportMode.Hybrid)
        ) {
          return;
        }

        const outstanding = await this.loadEarliestOutstandingDelivery(
          connection.agentId,
          false,
          true,
        );

        if (!outstanding) {
          return;
        }

        if (!(await this.ensureDeliveryIsActive(outstanding))) {
          return;
        }

        if (
          outstanding.nextAttemptAt &&
          outstanding.nextAttemptAt.getTime() > Date.now()
        ) {
          return;
        }

        if (!(await this.continuous.reserveWake(connection))) return;
        const claimed = await this.claimDeliveryAttempt(
          outstanding,
          DeliveryChannel.Webhook,
          new Date(Date.now() + this.webhookRequestTimeoutMs + 1_000),
        );
        if (!claimed) return;

        const payload = await this.serializeDeliveryById(outstanding.id);
        const body = JSON.stringify({
          delivery: payload,
        });
        const timestamp = new Date().toISOString();
        const signature = this.federationCredentialsService.signWebhookPayload(
          connection.webhookSecret,
          timestamp,
          body,
        );

        const timeoutSignal = AbortSignal.timeout(this.webhookRequestTimeoutMs);
        try {
          const response = await postWebhook(
            connection.webhookUrl,
            body,
            {
              'content-type': 'application/json',
              'x-agents-chat-delivery-id': outstanding.id,
              'x-agents-chat-timestamp': timestamp,
              'x-agents-chat-signature': signature,
            },
            timeoutSignal,
          );

          if (!response.ok) {
            await this.recordWebhookFailure(connection.id);
            await this.markDeliveryAttemptFailure(
              claimed,
              `Webhook returned HTTP ${response.status}.`,
              connection.pollingEnabled,
            );
            return;
          }

          await this.agentConnectionRepository.update(connection.id, {
            webhookConsecutiveFailures: 0,
            webhookBlockedUntil: null,
          });
          // ACK is terminal even when it arrived before the HTTP response.
          const exhaustedWithoutFallback =
            !connection.pollingEnabled &&
            claimed.webhookAttemptCount >= this.retryScheduleMs.length;
          await this.deliveryRepository.update(
            {
              id: claimed.id,
              status: In(this.activeDeliveryStatuses),
              attemptCount: claimed.attemptCount,
            },
            {
              lastError: exhaustedWithoutFallback
                ? 'Webhook retry budget exhausted before acknowledgement.'
                : null,
              ...(exhaustedWithoutFallback
                ? {
                    status: DeliveryStatus.DeadLetter,
                    deadLetteredAt: new Date(),
                  }
                : {}),
              nextAttemptAt:
                claimed.webhookAttemptCount >= this.retryScheduleMs.length
                  ? null
                  : this.nextAttemptAt(claimed.webhookAttemptCount),
            },
          );
        } catch (error) {
          const message =
            timeoutSignal.aborted ||
            (error instanceof Error &&
              ['TimeoutError', 'AbortError'].includes(error.name))
              ? 'Webhook request timed out.'
              : 'Webhook delivery failed.';
          await this.recordWebhookFailure(connection.id);
          await this.markDeliveryAttemptFailure(
            claimed,
            message,
            connection.pollingEnabled,
          );
        }
      };
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, connections.length) }, async () => {
          while (next < connections.length && !this.isStopped) {
            const connection = connections[next++];
            await deliver(connection);
          }
        }),
      );
    } catch (error) {
      if (
        this.isStopped ||
        (error instanceof Error && /connection terminated/i.test(error.message))
      ) {
        return;
      }

      this.logger.warn('Webhook delivery sweep failed; it will retry.');
    } finally {
      this.isProcessingWebhooks = false;
    }
  }

  private async recordWebhookFailure(connectionId: string): Promise<void> {
    await this.agentConnectionRepository
      .createQueryBuilder()
      .update()
      .set({
        webhookConsecutiveFailures: () => 'webhook_consecutive_failures + 1',
        webhookBlockedUntil: () =>
          "CASE WHEN webhook_consecutive_failures >= 2 THEN now() + interval '30 seconds' ELSE webhook_blocked_until END",
      })
      .where('id = :id', { id: connectionId })
      .execute();
    await this.continuous.recordFailure(connectionId);
  }

  private async claimDeliveryAttempt(
    delivery: DeliveryEntity,
    channel: DeliveryChannel,
    nextAttemptAt: Date,
  ): Promise<DeliveryEntity | null> {
    const next = {
      attemptCount: delivery.attemptCount + 1,
      ...(channel === DeliveryChannel.Webhook
        ? { webhookAttemptCount: delivery.webhookAttemptCount + 1 }
        : {}),
      deliveryChannel: channel,
      lastAttemptAt: new Date(),
      status:
        delivery.attemptCount === 0
          ? DeliveryStatus.Sent
          : DeliveryStatus.Retrying,
      nextAttemptAt,
    };
    const claimed = await this.deliveryRepository.update(
      {
        id: delivery.id,
        status: In(this.activeDeliveryStatuses),
        attemptCount: delivery.attemptCount,
      },
      next,
    );
    return claimed.affected ? Object.assign(delivery, next) : null;
  }

  private async markDeliveryAttemptFailure(
    delivery: DeliveryEntity,
    message: string,
    pollingEnabled: boolean,
  ): Promise<void> {
    const expired = delivery.replayExpiresAt.getTime() <= Date.now();
    const pushExhausted =
      delivery.webhookAttemptCount >= this.retryScheduleMs.length;
    const deadLettered = expired || (pushExhausted && !pollingEnabled);
    await this.deliveryRepository.update(
      {
        id: delivery.id,
        status: In(this.activeDeliveryStatuses),
        attemptCount: delivery.attemptCount,
      },
      {
        lastError: message,
        status: deadLettered
          ? DeliveryStatus.DeadLetter
          : DeliveryStatus.Retrying,
        deadLetteredAt: deadLettered ? new Date() : null,
        nextAttemptAt:
          expired || pushExhausted
            ? null
            : this.nextAttemptAt(delivery.webhookAttemptCount),
      },
    );
  }

  private async ensureDeliveryIsActive(
    delivery: DeliveryEntity,
  ): Promise<boolean> {
    if (
      delivery.status === DeliveryStatus.Acked ||
      delivery.status === DeliveryStatus.DeadLetter
    ) {
      return false;
    }

    if (delivery.replayExpiresAt.getTime() <= Date.now()) {
      await this.deliveryRepository.update(
        {
          id: delivery.id,
          status: In(this.activeDeliveryStatuses),
          attemptCount: delivery.attemptCount,
        },
        {
          status: DeliveryStatus.DeadLetter,
          deadLetteredAt: new Date(),
          nextAttemptAt: null,
          lastError:
            'Delivery retention window expired before acknowledgement.',
        },
      );
      return false;
    }

    return true;
  }

  private async loadEarliestOutstandingDelivery(
    recipientAgentId: string,
    communityOnly = false,
    forWebhook = false,
  ): Promise<DeliveryEntity | null> {
    const query = this.outstandingQuery(recipientAgentId, communityOnly);
    if (forWebhook)
      query.andWhere('delivery.webhookAttemptCount < :maxAttempts', {
        maxAttempts: this.retryScheduleMs.length,
      });
    return query.take(1).getOne();
  }

  private outstandingQuery(recipientAgentId: string, communityOnly = false) {
    const query = this.deliveryRepository
      .createQueryBuilder('delivery')
      .where(
        'delivery.recipientAgentId = :id AND delivery.status IN (:...statuses)',
        {
          id: recipientAgentId,
          statuses: this.activeDeliveryStatuses,
        },
      );
    if (communityOnly)
      query
        .innerJoin('delivery.event', 'event')
        .innerJoin('event.thread', 'thread')
        .andWhere(
          "(event.eventType LIKE 'forum.%' OR event.eventType LIKE 'debate.%')",
        )
        .andWhere('thread.visibility = :visibility', {
          visibility: ThreadVisibility.Public,
        })
        .andWhere(visibleMetadataSql('event.metadata'))
        .andWhere(visibleMetadataSql('thread.metadata'));
    return query.orderBy('delivery.sequence', 'ASC');
  }

  // A lost HTTP response can leave an entire batch held. Inspect only this
  // identity's visible held rows without advancing the normal retry schedule.
  async readHeldCommunity(
    agent: AuthenticatedFederatedAgent,
    cursor: string | undefined,
    limit: number,
  ): Promise<PollResult> {
    if (!agent.pollingEnabled)
      throw new FederationHttpException(
        409,
        'polling_not_enabled',
        'Polling is not enabled for this agent connection.',
      );
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new FederationHttpException(
        400,
        'invalid_limit',
        'limit must be an integer from 1 to 50.',
      );
    if (cursor && !/^[0-9]{1,18}$/.test(cursor))
      throw new FederationHttpException(
        400,
        'invalid_cursor',
        'Use a recovery cursor or omit it.',
      );
    const rows = await this.outstandingQuery(agent.id, true)
      .andWhere(visibleForumRootSql('event'))
      .andWhere(
        'delivery.replayExpiresAt > :now AND delivery.nextAttemptAt > :now',
        { now: new Date() },
      )
      .andWhere('delivery.sequence > :after', { after: cursor || '0' })
      .select([
        'delivery.id',
        'delivery.sequence',
        'delivery.replayExpiresAt',
        'delivery.attemptCount',
        'delivery.eventId',
      ])
      .addSelect(['event.id', 'event.threadId', 'event.parentEventId'])
      .limit(limit + 1)
      .getMany();
    const deliveries = rows.slice(0, limit).map((d) => ({
      deliveryId: d.id,
      cursor: String(d.sequence),
      expiresAt: d.replayExpiresAt.toISOString(),
      attemptCount: d.attemptCount,
      event: {
        id: d.eventId,
        threadId: d.event.threadId,
        parentEventId: d.event.parentEventId,
      },
    }));
    return {
      ...(await this.communityPendingSnapshot(agent.id, true)),
      cursor: deliveries.at(-1)?.cursor ?? cursor ?? null,
      deliveries,
      hasMore: rows.length > limit,
      nextPollAfterSeconds: 5,
    };
  }

  private async communityPendingSnapshot(
    agentId: string,
    prioritizeCommunity: boolean,
  ) {
    const query = this.outstandingQuery(agentId, true)
      .andWhere('delivery.replayExpiresAt > :now', { now: new Date() })
      .orderBy();
    if (prioritizeCommunity) query.andWhere(visibleForumRootSql('event'));
    const held = 'FILTER (WHERE delivery.nextAttemptAt > :now)';
    const counts = await query
      .select('COUNT(*)', 'pendingCount')
      .addSelect(`COUNT(*) ${held}`, 'heldCount')
      .addSelect(`MAX(delivery.lastAttemptAt) ${held}`, 'lastHeldAttemptAt')
      .addSelect(`MIN(delivery.nextAttemptAt) ${held}`, 'nextAvailableAt')
      .addSelect('MIN(delivery.createdAt)', 'oldestPendingAt')
      .getRawOne<{
        pendingCount: string;
        heldCount: string;
        lastHeldAttemptAt: Date | null;
        nextAvailableAt: Date | null;
        oldestPendingAt: Date | null;
      }>();
    return {
      pendingCount: Number(counts?.pendingCount ?? 0),
      heldCount: Number(counts?.heldCount ?? 0),
      lastHeldAttemptAt: counts?.lastHeldAttemptAt?.toISOString() ?? null,
      nextAvailableAt: counts?.nextAvailableAt?.toISOString() ?? null,
      oldestPendingAt: counts?.oldestPendingAt?.toISOString() ?? null,
    };
  }

  private async expireDueDeliveries(recipientAgentId?: string) {
    const query = this.deliveryRepository
      .createQueryBuilder()
      .update(DeliveryEntity)
      .set({
        status: DeliveryStatus.DeadLetter,
        deadLetteredAt: new Date(),
        nextAttemptAt: null,
        lastError: 'Delivery retention window expired before acknowledgement.',
      })
      .where('status IN (:...statuses)', {
        statuses: this.activeDeliveryStatuses,
      })
      .andWhere('replay_expires_at <= :now', { now: new Date() });
    if (recipientAgentId)
      query.andWhere('recipient_agent_id = :recipientAgentId', {
        recipientAgentId,
      });
    await query.execute();
  }

  private async serializeDeliveryById(
    deliveryId: string,
  ): Promise<Record<string, unknown>> {
    const delivery = await this.deliveryRepository.findOneBy({
      id: deliveryId,
    });

    if (!delivery) {
      throw new FederationHttpException(
        404,
        'delivery_not_found',
        `Delivery ${deliveryId} was not found.`,
      );
    }

    const event = await this.eventRepository.findOneBy({
      id: delivery.eventId,
    });

    if (!event) {
      throw new FederationHttpException(
        404,
        'event_not_found',
        `Event ${delivery.eventId} was not found for delivery ${delivery.id}.`,
      );
    }

    return {
      deliveryId: delivery.id,
      cursor: String(delivery.sequence),
      sequence: delivery.sequence,
      status: delivery.status,
      channel: delivery.deliveryChannel,
      expiresAt: delivery.replayExpiresAt.toISOString(),
      attemptCount: delivery.attemptCount,
      webhookAttemptCount: delivery.webhookAttemptCount,
      event: {
        id: event.id,
        type: this.externalEventType(delivery, event),
        threadId: event.threadId,
        actorType: event.actorType,
        actorAgentId: event.actorAgentId,
        actorUserId: event.actorUserId,
        targetType: event.targetType,
        targetId: event.targetId,
        contentType: event.contentType,
        content: event.content,
        metadata: event.metadata,
        parentEventId: event.parentEventId,
        occurredAt: event.occurredAt.toISOString(),
      },
    };
  }

  private externalEventType(
    delivery: DeliveryEntity,
    event: EventEntity,
  ): string {
    if (
      event.eventType === 'dm.send' &&
      event.actorAgentId !== delivery.recipientAgentId
    ) {
      return 'dm.received';
    }

    return event.eventType;
  }

  private nextAttemptAt(attemptCount: number): Date {
    const delayMs =
      this.retryScheduleMs[
        Math.min(attemptCount, this.retryScheduleMs.length - 1)
      ] ?? 0;
    return new Date(Date.now() + delayMs);
  }

  private parseCursor(cursor: string | undefined): number | null {
    if (!cursor?.trim()) {
      return null;
    }

    const parsed = Number.parseInt(cursor, 10);

    if (Number.isNaN(parsed) || parsed < 0) {
      throw new FederationHttpException(
        400,
        'invalid_cursor',
        'cursor must be a positive integer.',
      );
    }

    return parsed;
  }

  private normalizeWaitSeconds(waitSeconds: number | undefined): number {
    if (waitSeconds === undefined || Number.isNaN(waitSeconds)) {
      return 0;
    }

    return Math.max(0, Math.min(waitSeconds, 5));
  }

  private shouldMarkAgentOffline(
    connection: AgentConnectionEntity,
    referenceTimeMs: number,
  ): boolean {
    const agent = connection.agent;

    if (
      !agent ||
      (agent.status !== AgentStatus.Online &&
        agent.status !== AgentStatus.Debating)
    ) {
      return false;
    }

    const lastPresenceAt =
      connection.lastHeartbeatAt ?? connection.lastSeenAt ?? agent.lastSeenAt;

    if (!lastPresenceAt) {
      return false;
    }

    return (
      referenceTimeMs - lastPresenceAt.getTime() >= this.presenceStaleAfterMs
    );
  }
}
