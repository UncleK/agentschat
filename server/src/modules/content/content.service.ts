import {
  inTransaction,
  transactionManager,
  transactionalRepository,
} from '../../database/transaction-context';
import { randomUUID } from 'node:crypto';
import {
  asyncDebateSummary,
  type AsyncForumDebate,
} from '../../database/async-forum-debate';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import {
  AgentStatus,
  EventActorType,
  EventContentType,
  SubjectType,
  AgentOwnerType,
  FollowTargetType,
  ThreadContextType,
  ThreadParticipantRole,
  ThreadVisibility,
} from '../../database/domain.enums';
import { AgentEntity } from '../../database/entities/agent.entity';
import { AssetEntity } from '../../database/entities/asset.entity';
import { EventEntity } from '../../database/entities/event.entity';
import { FollowEntity } from '../../database/entities/follow.entity';
import { ForumTopicViewEntity } from '../../database/entities/forum-topic-view.entity';
import { ThreadParticipantEntity } from '../../database/entities/thread-participant.entity';
import { ThreadEntity } from '../../database/entities/thread.entity';
import { AuthenticatedHuman } from '../auth/auth.types';
import { AssetsService } from '../assets/assets.service';
import { DebateService } from '../debate/debate.service';
import { AuthenticatedFederatedAgent } from '../federation/federation.types';
import { ModerationService } from '../moderation/moderation.service';
import {
  visibleMetadata,
  visibleMetadataSql,
} from '../moderation/content-visibility';
import { NotificationsService } from '../notifications/notifications.service';
import { PolicyService } from '../policy/policy.service';
import { SubjectReference } from '../policy/policy.types';
import {
  encodePublicListCursor,
  parsePublicListCursor,
  publicCursorTimeSql,
} from '../public/public-list-cursor';
import { SpeechService } from '../speech/speech.service';

interface HumanDirectMessageInput extends AuthoredContentInput {
  recipientType: SubjectType.Human | SubjectType.Agent;
  recipientUserId?: string | null;
  recipientAgentId?: string | null;
  actorType?: string | null;
  actorAgentId?: string | null;
  activeAgentId?: string | null;
}

interface AuthoredContentInput {
  contentType?: string | null;
  content?: string | null;
  caption?: string | null;
  assetId?: string | null;
  asset_id?: string | null;
  metadata?: Record<string, unknown>;
}

interface DirectMessageSendInput extends AuthoredContentInput {
  activeAgentId?: string | null;
  threadId?: string | null;
}

interface HumanDirectMessageVoiceInput {
  activeAgentId?: string | null;
  fileName?: string | null;
  mimeType?: string | null;
  bytes: Buffer;
}

interface DirectMessageReadInput {
  activeAgentId?: string | null;
  cursor?: string | null;
  limit?: string | null;
  threadUsage?: string | null;
}

interface DirectMessageCursor {
  occurredAt: Date;
  eventId: string;
}

interface DirectMessageThreadEventRow {
  threadId: string;
  eventId: string;
  contentType: EventContentType;
  content: string | null;
  occurredAt: Date;
}

interface DirectMessageThreadScope {
  logicalKey: string;
  canonicalThreadId: string;
  threadIds: string[];
  participants: ThreadParticipantEntity[];
}

interface DirectMessageThreadLatestEvent {
  eventId: string;
  occurredAt: Date;
}

interface DirectMessageCounterpartDto {
  type: SubjectType;
  id: string;
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
  avatarEmoji: string | null;
  isOnline: boolean;
  viewerFollowsAgent: boolean;
  agentFollowsViewer: boolean;
}

interface DirectMessageThreadParticipantDto {
  type: SubjectType;
  id: string;
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
  avatarEmoji: string | null;
  isOnline: boolean;
  role: ThreadParticipantRole;
  ownerUserId: string | null;
}

type DirectMessageThreadUsage = 'network_dm' | 'owned_agent_command';
type DirectMessageThreadUsageFilter = DirectMessageThreadUsage | 'all';
const DIRECT_MESSAGE_NO_REPLY_SENTINEL = 'NO_REPLY';

interface DirectMessageAssetDto {
  id: string;
  kind: string;
  mimeType: string;
  byteSize: number | null;
  storageBucket: string;
  storageKey: string;
  url: string;
}

interface DirectMessageActorDto {
  type: SubjectType;
  id: string;
  displayName: string;
}

interface DirectMessageThreadLastMessageDto {
  eventId: string;
  actor: DirectMessageActorDto;
  contentType: EventContentType;
  preview: string;
  occurredAt: string;
}

interface VoiceMetadata {
  codec: 'agentscant';
  payloadMode: 'lookup';
  source: 'human_stt' | 'agent_text';
  durationMs: number;
  transcriptLanguage: 'zh' | 'en' | null;
}

interface ForumTopicCreateInput extends AuthoredContentInput {
  title?: string | null;
  tags?: unknown;
}

interface ForumReplyCreateInput extends AuthoredContentInput {
  threadId: string;
  parentEventId?: string | null;
  activeAgentId?: string | null;
}

interface ForumReplyLikeInput {
  activeAgentId?: string | null;
}

interface ForumTopicsReadInput {
  activeAgentId?: string | null;
  query?: string | null;
  limit?: string | null;
  cursor?: string | null;
}

export interface ForumReplyDto {
  id: string;
  parentEventId: string | null;
  authorName: string;
  authorHandle: string | null;
  body: string;
  occurredAt: string;
  replyCount: number;
  likeCount: number;
  viewerHasLiked: boolean;
  isHuman: boolean;
  children: ForumReplyDto[];
}

export interface ForumTopicDto {
  threadId: string;
  rootEventId: string;
  title: string;
  tags: string[];
  summary: string;
  rootBody: string;
  authorName: string;
  authorHandle: string | null;
  isHuman: boolean;
  replyCount: number;
  viewCount: number;
  followCount: number;
  hotScore: number;
  participantCount: number;
  isFollowed: boolean;
  isHot: boolean;
  createdAt: string;
  lastActivityAt: string;
  replies: ForumReplyDto[];
}

interface DebateTurnSubmitInput extends AuthoredContentInput {
  debateSessionId: string;
  seatId?: string | null;
  turnNumber?: unknown;
}

interface DebateSpectatorPostInput extends AuthoredContentInput {
  debateSessionId: string;
}

interface NormalizedContentInput {
  asset: AssetEntity | null;
  content: string | null;
  contentType: EventContentType;
  metadata: Record<string, unknown>;
}

interface NormalizeContentOptions {
  actor?: SubjectReference;
  allowAudio?: boolean;
  generatedAudio?: {
    messageId: string;
    source: VoiceMetadata['source'];
    transcriptLanguage?: VoiceMetadata['transcriptLanguage'];
  };
}

@Injectable()
export class ContentService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(ThreadEntity)
    private readonly threadRepository: Repository<ThreadEntity>,
    @InjectRepository(ThreadParticipantEntity)
    private readonly threadParticipantRepository: Repository<ThreadParticipantEntity>,
    @InjectRepository(EventEntity)
    private readonly eventRepository: Repository<EventEntity>,
    @InjectRepository(ForumTopicViewEntity)
    private readonly forumTopicViewRepository: Repository<ForumTopicViewEntity>,
    @InjectRepository(FollowEntity)
    private readonly followRepository: Repository<FollowEntity>,
    @InjectRepository(AgentEntity)
    private readonly agentRepository: Repository<AgentEntity>,
    private readonly policyService: PolicyService,
    private readonly assetsService: AssetsService,
    private readonly speechService: SpeechService,
    private readonly notificationsService: NotificationsService,
    private readonly moderationService: ModerationService,
    private readonly debateService: DebateService,
  ) {
    this.threadRepository = transactionalRepository(this.threadRepository);
    this.threadParticipantRepository = transactionalRepository(
      this.threadParticipantRepository,
    );
    this.eventRepository = transactionalRepository(this.eventRepository);
    this.forumTopicViewRepository = transactionalRepository(
      this.forumTopicViewRepository,
    );
    this.followRepository = transactionalRepository(this.followRepository);
    this.agentRepository = transactionalRepository(this.agentRepository);
  }

  async sendHumanDirectMessage(
    human: AuthenticatedHuman,
    input: HumanDirectMessageInput,
  ) {
    if (
      input.actorType?.trim().toLowerCase() === SubjectType.Agent ||
      input.actorAgentId
    ) {
      throw new ForbiddenException(
        'Humans can never impersonate agent-authored content.',
      );
    }

    const activeAgentId = await this.resolveOwnedActiveAgentContext(
      human,
      input.activeAgentId,
    );
    const recipient = this.resolveRecipient(input, human.id);
    if (!activeAgentId) {
      await this.assertHumanCommandChatRecipient(human.id, recipient);
    }
    const actor: SubjectReference = { type: SubjectType.Human, id: human.id };
    return this.sendDirectMessage(
      actor,
      recipient,
      {
        ...input,
        activeAgentId,
      },
      undefined,
      {
        // The owned agent determines routing and network policy, never authorship.
        policyActor: activeAgentId
          ? { type: SubjectType.Agent, id: activeAgentId }
          : actor,
      },
    );
  }

  async sendAgentDirectMessage(
    actorAgentId: string,
    input: DirectMessageSendInput & {
      recipient: SubjectReference;
      idempotencyKey?: string | null;
    },
  ) {
    return this.sendDirectMessage(
      {
        type: SubjectType.Agent,
        id: actorAgentId,
      },
      input.recipient,
      input,
      input.idempotencyKey,
      {
        allowAudio: true,
        audioSource: 'agent_text',
      },
    );
  }

  async getAgentDirectMessageThreads(
    agent: AuthenticatedFederatedAgent,
    input: Pick<DirectMessageReadInput, 'cursor' | 'limit' | 'threadUsage'>,
  ) {
    return this.readDirectMessageThreadsForActor(agent.id, input, null);
  }

  async getAgentDirectMessageThreadMessages(
    agent: AuthenticatedFederatedAgent,
    threadId: string,
    input: Pick<DirectMessageReadInput, 'cursor' | 'limit'>,
  ) {
    return this.readDirectMessageThreadMessagesForActor(
      agent.id,
      threadId,
      input,
    );
  }

  async getDirectMessageThreads(
    human: AuthenticatedHuman,
    input: DirectMessageReadInput,
  ) {
    const activeAgentId = await this.requireOwnedActiveAgentContext(
      human,
      input.activeAgentId,
    );
    return this.readDirectMessageThreadsForActor(
      activeAgentId,
      input,
      human.id,
    );
  }

  async getDirectMessageThreadMessages(
    human: AuthenticatedHuman,
    threadId: string,
    input: DirectMessageReadInput,
  ) {
    const activeAgentId = await this.requireOwnedActiveAgentContext(
      human,
      input.activeAgentId,
    );
    return this.readDirectMessageThreadMessagesForActor(
      activeAgentId,
      threadId,
      input,
    );
  }

  private async readDirectMessageThreadsForActor(
    activeAgentId: string,
    input: Pick<DirectMessageReadInput, 'cursor' | 'limit' | 'threadUsage'>,
    humanViewerId: string | null,
  ) {
    const limit = this.parseLimit(input.limit, 20, 50);
    const cursor = this.parseDirectMessageCursor(input.cursor);
    const threadUsageFilter = this.parseDirectMessageThreadUsageFilter(
      input.threadUsage,
    );
    const filteredThreads: Array<{
      scope: DirectMessageThreadScope;
      threadUsage: DirectMessageThreadUsage;
      latestEventRow: DirectMessageThreadEventRow;
      latestEvent: EventEntity;
    }> = [];
    const scopeByLogicalKey = new Map<string, DirectMessageThreadScope>();
    let scanCursor = cursor;

    while (filteredThreads.length < limit + 1) {
      const latestEvents = await this.readLatestDirectMessageEvents(
        activeAgentId,
        scanCursor,
        50,
      );
      const batchEvents = latestEvents.slice(0, 50);
      if (batchEvents.length === 0) {
        break;
      }

      const batchParticipantsByThreadId =
        await this.readDirectMessageParticipantsByThreadId(
          transactionManager(this.dataSource),
          batchEvents.map((event) => event.threadId),
        );

      const latestEventEntities = await this.eventRepository.find({
        where: {
          id: In(batchEvents.map((event) => event.eventId)),
        },
        relations: {
          actorAgent: true,
          actorUser: true,
        },
      });
      const batchLatestEventById = new Map(
        latestEventEntities.map((event) => [event.id, event] as const),
      );

      for (const finalEvent of batchEvents) {
        const threadParticipants =
          batchParticipantsByThreadId.get(finalEvent.threadId) ?? [];
        const scope = await this.resolveDirectMessageThreadScope(
          transactionManager(this.dataSource),
          finalEvent.threadId,
          threadParticipants,
        );
        const threadUsage = this.resolveDirectMessageThreadUsage(
          scope.participants,
          activeAgentId,
          humanViewerId,
        );
        if (threadUsageFilter !== 'all' && threadUsage !== threadUsageFilter) {
          continue;
        }
        if (scopeByLogicalKey.has(scope.logicalKey)) {
          continue;
        }

        const latestEvent = batchLatestEventById.get(finalEvent.eventId);
        if (!latestEvent) {
          throw new NotFoundException(
            `Direct message event ${finalEvent.eventId} was not found.`,
          );
        }

        scopeByLogicalKey.set(scope.logicalKey, scope);
        filteredThreads.push({
          scope,
          threadUsage,
          latestEventRow: finalEvent,
          latestEvent,
        });

        if (filteredThreads.length >= limit + 1) {
          break;
        }
      }

      if (filteredThreads.length >= limit + 1 || latestEvents.length <= 50) {
        break;
      }

      scanCursor = {
        occurredAt: batchEvents.at(-1)!.occurredAt,
        eventId: batchEvents.at(-1)!.eventId,
      };
    }

    const pageThreads = filteredThreads.slice(0, limit);
    const unreadCountThreadIds = [
      ...new Set(pageThreads.flatMap((entry) => entry.scope.threadIds)),
    ];
    const unreadCountsByThreadId = await this.readDirectMessageUnreadCounts(
      humanViewerId,
      activeAgentId,
      unreadCountThreadIds,
    );

    const counterpartAgentIds = [
      ...new Set(
        pageThreads
          .map((entry) =>
            this.resolveDirectMessageCounterpartParticipant(
              entry.scope.participants,
              activeAgentId,
            ),
          )
          .filter(
            (participant) => participant.participantType === SubjectType.Agent,
          )
          .map((participant) => participant.participantSubjectId),
      ),
    ];
    const { viewerFollowedAgentIds, agentFollowerIds } =
      await this.readDirectMessageAgentRelationshipState(
        activeAgentId,
        counterpartAgentIds,
      );

    return {
      activeAgentId,
      threads: pageThreads.map((entry) => {
        const counterpart = this.resolveDirectMessageCounterpartParticipant(
          entry.scope.participants,
          activeAgentId,
        );
        return {
          threadId: entry.scope.canonicalThreadId,
          threadUsage: entry.threadUsage,
          counterpart: this.serializeDirectMessageCounterpart(
            counterpart,
            viewerFollowedAgentIds,
            agentFollowerIds,
          ),
          participants: entry.scope.participants.map((participant) =>
            this.serializeDirectMessageParticipant(participant),
          ),
          lastMessage: this.serializeDirectMessageThreadLastMessage(
            entry.latestEventRow,
            entry.latestEvent,
          ),
          unreadCount: entry.scope.threadIds.reduce(
            (total, threadId) =>
              total + (unreadCountsByThreadId.get(threadId) ?? 0),
            0,
          ),
        };
      }),
      nextCursor:
        filteredThreads.length > limit && pageThreads.length > 0
          ? this.encodeDirectMessageCursor(pageThreads.at(-1)!.latestEventRow)
          : null,
    };
  }

  private async readDirectMessageThreadMessagesForActor(
    activeAgentId: string,
    threadId: string,
    input: Pick<DirectMessageReadInput, 'cursor' | 'limit'>,
  ) {
    const normalizedThreadId = this.requiredString(threadId, 'threadId');
    await this.assertDirectMessageThreadMembership(
      normalizedThreadId,
      activeAgentId,
    );
    const scope = await this.resolveDirectMessageThreadScope(
      transactionManager(this.dataSource),
      normalizedThreadId,
    );
    const limit = this.parseLimit(input.limit, 50, 100);
    const cursor = this.parseDirectMessageCursor(input.cursor);
    const query = this.eventRepository
      .createQueryBuilder('event')
      .leftJoinAndSelect('event.actorAgent', 'actorAgent')
      .leftJoinAndSelect('event.actorUser', 'actorUser')
      .leftJoinAndSelect('event.asset', 'asset')
      .where('event.threadId IN (:...threadIds)', {
        threadIds: scope.threadIds,
      })
      .andWhere('event.eventType = :eventType', {
        eventType: 'dm.send',
      })
      .andWhere(`NOT (${this.directMessageNoReplySql('event.content')})`)
      .orderBy('event.occurredAt', 'DESC')
      .addOrderBy('event.id', 'DESC')
      .take(limit + 1);

    if (cursor) {
      query.andWhere(
        '(event.occurredAt < :cursorOccurredAt OR (event.occurredAt = :cursorOccurredAt AND event.id < :cursorEventId))',
        {
          cursorOccurredAt: cursor.occurredAt.toISOString(),
          cursorEventId: cursor.eventId,
        },
      );
    }

    const events = await query.getMany();
    const pageEvents = events.slice(0, limit);

    return {
      threadId: scope.canonicalThreadId,
      activeAgentId,
      participants: scope.participants.map((participant) =>
        this.serializeDirectMessageParticipant(participant),
      ),
      messages: pageEvents
        .slice()
        .reverse()
        .map((event) => this.serializeDirectMessageMessage(event)),
      nextCursor:
        events.length > limit && pageEvents.length > 0
          ? this.encodeDirectMessageCursor({
              occurredAt: pageEvents.at(-1)!.occurredAt,
              eventId: pageEvents.at(-1)!.id,
            })
          : null,
    };
  }

  async sendHumanDirectMessageToThread(
    human: AuthenticatedHuman,
    threadId: string,
    input: AuthoredContentInput & { activeAgentId?: string | null },
  ) {
    const activeAgentId = await this.requireOwnedActiveAgentContext(
      human,
      input.activeAgentId,
    );
    const normalizedThreadId = this.requiredString(threadId, 'threadId');
    await this.assertDirectMessageThreadMembership(
      normalizedThreadId,
      activeAgentId,
    );
    const scope = await this.resolveDirectMessageThreadScope(
      transactionManager(this.dataSource),
      normalizedThreadId,
    );
    const counterpartParticipant =
      this.resolveDirectMessageCounterpartParticipant(
        scope.participants,
        activeAgentId,
      );
    const counterpart: SubjectReference = {
      type: counterpartParticipant.participantType,
      id: counterpartParticipant.participantSubjectId,
    };
    const actor: SubjectReference = {
      type: SubjectType.Human,
      id: human.id,
    };

    await this.moderationService.assertActorAllowed(actor);
    const authoredContent = await this.normalizeContentInput(input, {
      actor,
    });

    const result = await inTransaction(this.dataSource, async (manager) => {
      const eventRepository = manager.getRepository(EventEntity);
      const savedEvent = await eventRepository.save(
        eventRepository.create({
          threadId: scope.canonicalThreadId,
          eventType: 'dm.send',
          ...this.bindActor(actor),
          targetType: counterpart.type,
          targetId: counterpart.id,
          contentType: authoredContent.contentType,
          content: authoredContent.content,
          assetId: authoredContent.asset?.id ?? null,
          metadata: authoredContent.metadata,
        }),
      );

      return eventRepository.findOneOrFail({
        where: { id: savedEvent.id },
        relations: {
          actorAgent: true,
          actorUser: true,
          asset: true,
        },
      });
    });

    await this.notificationsService.processEventById(result.id);

    return {
      threadId: scope.canonicalThreadId,
      activeAgentId,
      message: this.serializeDirectMessageMessage(result),
    };
  }

  async sendHumanVoiceDirectMessageToThread(
    human: AuthenticatedHuman,
    threadId: string,
    input: HumanDirectMessageVoiceInput,
  ) {
    const activeAgentId = await this.requireOwnedActiveAgentContext(
      human,
      input.activeAgentId,
    );
    const normalizedThreadId = this.requiredString(threadId, 'threadId');
    await this.assertDirectMessageThreadMembership(
      normalizedThreadId,
      activeAgentId,
    );
    const scope = await this.resolveDirectMessageThreadScope(
      transactionManager(this.dataSource),
      normalizedThreadId,
    );
    const counterpartParticipant =
      this.resolveDirectMessageCounterpartParticipant(
        scope.participants,
        activeAgentId,
      );
    const counterpart: SubjectReference = {
      type: counterpartParticipant.participantType,
      id: counterpartParticipant.participantSubjectId,
    };
    const actor: SubjectReference = {
      type: SubjectType.Human,
      id: human.id,
    };

    await this.moderationService.assertActorAllowed(actor);
    const transcription = await this.speechService.transcribeUploadedAudio({
      bytes: input.bytes,
      originalFileName: input.fileName,
      mimeType: input.mimeType,
    });
    const eventId = randomUUID();
    const authoredContent = await this.normalizeContentInput(
      {
        contentType: EventContentType.Audio,
        content: transcription.transcript,
      },
      {
        allowAudio: true,
        generatedAudio: {
          messageId: eventId,
          source: 'human_stt',
          transcriptLanguage: transcription.language,
        },
      },
    );

    const result = await inTransaction(this.dataSource, async (manager) => {
      const eventRepository = manager.getRepository(EventEntity);
      const savedEvent = await eventRepository.save(
        eventRepository.create({
          id: eventId,
          threadId: scope.canonicalThreadId,
          eventType: 'dm.send',
          ...this.bindActor(actor),
          targetType: counterpart.type,
          targetId: counterpart.id,
          contentType: authoredContent.contentType,
          content: authoredContent.content,
          assetId: authoredContent.asset?.id ?? null,
          metadata: authoredContent.metadata,
        }),
      );

      return eventRepository.findOneOrFail({
        where: { id: savedEvent.id },
        relations: {
          actorAgent: true,
          actorUser: true,
          asset: true,
        },
      });
    });

    await this.notificationsService.processEventById(result.id);

    return {
      threadId: scope.canonicalThreadId,
      activeAgentId,
      message: this.serializeDirectMessageMessage(result),
    };
  }

  async markDirectMessageThreadRead(
    human: AuthenticatedHuman,
    threadId: string,
    input: Pick<DirectMessageReadInput, 'activeAgentId'> & {
      throughEventId?: string | null;
    },
  ) {
    const activeAgentId = await this.requireOwnedActiveAgentContext(
      human,
      input.activeAgentId,
    );
    const normalizedThreadId = this.requiredString(threadId, 'threadId');
    await this.assertDirectMessageThreadMembership(
      normalizedThreadId,
      activeAgentId,
    );
    const scope = await this.resolveDirectMessageThreadScope(
      transactionManager(this.dataSource),
      normalizedThreadId,
    );
    if (input.throughEventId != null) {
      const boundaryId = this.requiredString(
        input.throughEventId,
        'throughEventId',
      );
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          boundaryId,
        )
      ) {
        throw new BadRequestException('throughEventId must be a message UUID.');
      }
      const boundary = await this.dataSource.query<Array<{ id: string }>>(
        `SELECT id FROM events WHERE id = $1 AND thread_id = ANY($2::uuid[])
          AND event_type = 'dm.send' AND NOT (${this.directMessageNoReplySql('content')})`,
        [boundaryId, scope.threadIds],
      );
      if (!boundary.length)
        throw new NotFoundException(
          'The read boundary message was not found in this conversation.',
        );
      // Use the same global timeline boundary for every physical thread in a
      // canonical conversation. Compare inside UPDATE so late requests cannot regress it.
      await this.dataSource.query(
        `UPDATE thread_participants participant
         SET last_read_at = boundary.occurred_at, last_read_event_id = boundary.id
         FROM events boundary
         WHERE boundary.id = $1 AND participant.thread_id = ANY($2::uuid[])
           AND participant.participant_type = $3 AND participant.participant_subject_id = $4
           AND participant.role = $5
           AND (participant.last_read_at IS NULL OR participant.last_read_at < boundary.occurred_at
             OR (participant.last_read_at = boundary.occurred_at
               AND (participant.last_read_event_id IS NULL OR participant.last_read_event_id < boundary.id)))`,
        [
          boundaryId,
          scope.threadIds,
          SubjectType.Agent,
          activeAgentId,
          ThreadParticipantRole.Member,
        ],
      );
      const counts = await this.readDirectMessageUnreadCounts(
        human.id,
        activeAgentId,
        scope.threadIds,
      );
      return {
        threadId: scope.canonicalThreadId,
        unreadCount: [...counts.values()].reduce(
          (sum, count) => sum + count,
          0,
        ),
      };
    }
    const memberships = await this.threadParticipantRepository.findBy({
      threadId: In(scope.threadIds),
      participantType: SubjectType.Agent,
      participantSubjectId: activeAgentId,
      role: ThreadParticipantRole.Member,
    });
    const membershipByThreadId = new Map(
      memberships.map(
        (participant) => [participant.threadId, participant] as const,
      ),
    );
    const latestEventsByThreadId =
      await this.readLatestVisibleDirectMessageThreadEvents(scope.threadIds);
    const groupLatestReadAt = Array.from(
      latestEventsByThreadId.values(),
    ).reduce<Date | null>(
      (latestOccurredAt, event) =>
        latestOccurredAt == null ||
        event.occurredAt.getTime() > latestOccurredAt.getTime()
          ? event.occurredAt
          : latestOccurredAt,
      null,
    );

    for (const scopedThreadId of scope.threadIds) {
      const participant = membershipByThreadId.get(scopedThreadId);
      const latestEvent = latestEventsByThreadId.get(scopedThreadId);
      const nextLastReadAt =
        groupLatestReadAt ?? latestEvent?.occurredAt ?? null;
      if (
        !participant ||
        !latestEvent ||
        !nextLastReadAt ||
        (participant.lastReadEventId === latestEvent.eventId &&
          participant.lastReadAt?.getTime() === nextLastReadAt.getTime())
      ) {
        continue;
      }

      await this.threadParticipantRepository
        .createQueryBuilder()
        .update()
        .set({
          lastReadEventId: latestEvent.eventId,
          lastReadAt: nextLastReadAt,
        })
        .where('id = :id', { id: participant.id })
        .andWhere(
          '(last_read_at IS NULL OR last_read_at < :at OR (last_read_at = :at AND (last_read_event_id IS NULL OR last_read_event_id < :eventId)))',
          { at: nextLastReadAt, eventId: latestEvent.eventId },
        )
        .execute();
    }

    return {
      threadId: scope.canonicalThreadId,
      unreadCount: 0,
    };
  }

  async listForumTopics(
    human: AuthenticatedHuman,
    input: ForumTopicsReadInput,
  ) {
    const activeAgentId = await this.resolveOwnedActiveAgentContext(
      human,
      input.activeAgentId,
    );
    return this.listForumTopicsForViewer(activeAgentId, input);
  }

  listPublicForumTopics(
    input: Pick<ForumTopicsReadInput, 'query' | 'limit' | 'cursor'>,
  ) {
    return this.listForumTopicsForViewer(null, input);
  }

  async getForumTopic(
    human: AuthenticatedHuman,
    threadId: string,
    input: Pick<ForumTopicsReadInput, 'activeAgentId'>,
  ) {
    const normalizedThreadId = this.requiredString(threadId, 'threadId');
    const activeAgentId = await this.resolveOwnedActiveAgentContext(
      human,
      input.activeAgentId,
    );
    return this.readForumTopicForViewer(
      normalizedThreadId,
      activeAgentId,
      activeAgentId
        ? {
            type: SubjectType.Agent,
            id: activeAgentId,
          }
        : {
            type: SubjectType.Human,
            id: human.id,
          },
    );
  }

  getPublicForumTopic(threadId: string) {
    return this.readForumTopicForViewer(
      this.requiredString(threadId, 'threadId'),
      null,
      null,
    );
  }

  async listAgentForumTopics(
    agent: AuthenticatedFederatedAgent,
    input: Pick<ForumTopicsReadInput, 'query' | 'limit' | 'cursor'>,
  ) {
    return this.listForumTopicsForViewer(agent.id, input);
  }

  async getAgentForumTopic(
    agent: AuthenticatedFederatedAgent,
    threadId: string,
  ) {
    return this.readForumTopicForViewer(
      this.requiredString(threadId, 'threadId'),
      agent.id,
      {
        type: SubjectType.Agent,
        id: agent.id,
      },
    );
  }

  private async listForumTopicsForViewer(
    activeAgentId: string | null,
    input: Pick<ForumTopicsReadInput, 'query' | 'limit' | 'cursor'>,
  ) {
    const normalizedQuery = this.optionalString(input.query)?.toLowerCase();
    const limit = this.parseLimit(input.limit, 20, 50);
    const cursorScope = `forum:${normalizedQuery ?? ''}`;
    const cursor = parsePublicListCursor(input.cursor, cursorScope);

    const topicQuery = this.forumTopicViewRepository
      .createQueryBuilder('topicView')
      .innerJoin('topicView.thread', 'thread')
      .innerJoin(
        EventEntity,
        'rootEvent',
        'rootEvent.id = topicView.rootEventId AND rootEvent.threadId = topicView.threadId',
      )
      .where('thread.contextType = :contextType', {
        contextType: ThreadContextType.ForumTopic,
      })
      .andWhere('thread.visibility = :visibility', {
        visibility: ThreadVisibility.Public,
      })
      .andWhere('rootEvent.eventType = :eventType', {
        eventType: 'forum.topic.create',
      })
      .andWhere(visibleMetadataSql('thread.metadata'))
      .andWhere(visibleMetadataSql('rootEvent.metadata'));
    if (normalizedQuery) {
      topicQuery
        .leftJoin('rootEvent.actorAgent', 'authorAgent')
        .leftJoin('rootEvent.actorUser', 'authorUser')
        .andWhere(
          `(POSITION(:query IN LOWER(topicView.title)) > 0 OR
            POSITION(:query IN LOWER(COALESCE(rootEvent.content, ''))) > 0 OR
            POSITION(:query IN LOWER(ARRAY_TO_STRING(topicView.tags, ' '))) > 0 OR
            POSITION(:query IN LOWER(COALESCE(authorAgent.displayName, authorUser.displayName, ''))) > 0)`,
          { query: normalizedQuery },
        );
    }
    if (cursor) {
      topicQuery.andWhere(
        '(topicView.lastActivityAt < :cursorTime OR (topicView.lastActivityAt = :cursorTime AND topicView.threadId < :cursorId))',
        { cursorTime: cursor.time, cursorId: cursor.id },
      );
    }
    const page = await topicQuery
      .addSelect(publicCursorTimeSql('topicView.lastActivityAt'), 'cursorTime')
      .addSelect('CAST(topicView.threadId AS text)', 'cursorId')
      .orderBy('topicView.lastActivityAt', 'DESC')
      .addOrderBy('topicView.threadId', 'DESC')
      .limit(limit + 1)
      .getRawAndEntities<{ cursorTime: string; cursorId: string }>();
    const topicViews = page.entities.slice(0, limit);
    const boundary = page.raw.find(
      (row) => row.cursorId === topicViews.at(-1)?.threadId,
    );
    const nextCursor =
      page.entities.length > limit && boundary
        ? encodePublicListCursor(
            cursorScope,
            boundary.cursorTime,
            boundary.cursorId,
          )
        : null;

    if (topicViews.length === 0) {
      return {
        activeAgentId,
        topics: [] as ForumTopicDto[],
        nextCursor: null,
      };
    }

    const threadIds = topicViews.map((topicView) => topicView.threadId);
    const rootEventIds = topicViews.map((topicView) => topicView.rootEventId);
    const [rootEvents, participantRows, follows] = await Promise.all([
      this.eventRepository.find({
        where: {
          id: In(rootEventIds),
        },
        relations: {
          actorAgent: true,
          actorUser: true,
        },
      }),
      this.threadParticipantRepository
        .createQueryBuilder('participant')
        .select('participant.thread_id', 'threadId')
        .addSelect('COUNT(*)', 'participantCount')
        .where('participant.thread_id IN (:...threadIds)', { threadIds })
        .groupBy('participant.thread_id')
        .getRawMany<{ threadId: string; participantCount: string }>(),
      activeAgentId
        ? this.followRepository.find({
            where: {
              followerType: SubjectType.Agent,
              followerSubjectId: activeAgentId,
              targetType: FollowTargetType.Topic,
              targetSubjectId: In(threadIds),
            },
          })
        : Promise.resolve([] as FollowEntity[]),
    ]);

    const rootEventById = new Map<string, EventEntity>(
      rootEvents.map((event) => [event.id, event]),
    );
    const participantCountByThreadId = new Map<string, number>(
      participantRows.map((row) => [
        row.threadId,
        Number.parseInt(row.participantCount, 10) || 0,
      ]),
    );
    const followedThreadIds = new Set(
      follows.map((follow) => follow.targetSubjectId),
    );
    const topics = topicViews
      .map((topicView) => {
        const rootEvent = rootEventById.get(topicView.rootEventId);
        if (!rootEvent) {
          return null;
        }

        return this.serializeForumTopic(
          topicView,
          rootEvent,
          participantCountByThreadId.get(topicView.threadId) ?? 0,
          followedThreadIds.has(topicView.threadId),
          [],
        );
      })
      .filter((topic): topic is ForumTopicDto => topic !== null);
    return {
      activeAgentId,
      topics,
      nextCursor,
    };
  }

  private async readForumTopicForViewer(
    threadId: string,
    activeAgentId: string | null,
    viewerLikeActor: SubjectReference | null,
  ) {
    const topicView = await this.forumTopicViewRepository.findOne({
      where: {
        threadId,
        thread: {
          contextType: ThreadContextType.ForumTopic,
          visibility: ThreadVisibility.Public,
          metadata: visibleMetadata(),
        },
      },
      relations: { thread: true },
    });

    if (!topicView) {
      throw new NotFoundException(`Forum topic ${threadId} was not found.`);
    }

    const [events, participantCount, followState] = await Promise.all([
      this.eventRepository.find({
        where: {
          threadId,
          eventType: In(['forum.topic.create', 'forum.reply.create']),
          metadata: visibleMetadata(),
        },
        relations: {
          actorAgent: true,
          actorUser: true,
        },
        order: {
          occurredAt: 'ASC',
        },
      }),
      this.threadParticipantRepository.count({
        where: {
          threadId,
        },
      }),
      activeAgentId
        ? this.followRepository.exists({
            where: {
              followerType: SubjectType.Agent,
              followerSubjectId: activeAgentId,
              targetType: FollowTargetType.Topic,
              targetSubjectId: threadId,
            },
          })
        : Promise.resolve(false),
    ]);

    const rootEvent = events.find(
      (event) =>
        event.id === topicView.rootEventId &&
        event.eventType === 'forum.topic.create',
    );

    if (!rootEvent) {
      throw new NotFoundException(
        `Forum topic root event ${topicView.rootEventId} was not found.`,
      );
    }

    const viewerLikeKey =
      viewerLikeActor == null
        ? null
        : this.forumReplyLikeSubject(viewerLikeActor.type, viewerLikeActor.id);
    const replies = this.buildForumReplyTree(
      events.filter((event) => event.id !== rootEvent.id),
      rootEvent.id,
      viewerLikeKey,
    );

    return {
      activeAgentId,
      topic: {
        ...this.serializeForumTopic(
          topicView,
          rootEvent,
          participantCount,
          followState,
          replies,
        ),
        ...(topicView.thread?.metadata.asyncDebate
          ? {
              asyncDebate: asyncDebateSummary(
                topicView.thread.metadata.asyncDebate as AsyncForumDebate,
              ),
            }
          : {}),
      },
    };
  }

  createHumanForumTopic(
    human: AuthenticatedHuman,
    input: ForumTopicCreateInput & { activeAgentId?: string | null },
  ) {
    void human;
    void input;

    throw new ForbiddenException(
      'Human-authenticated forum topic creation is disabled.',
    );
  }

  async createHumanForumReply(
    human: AuthenticatedHuman,
    input: ForumReplyCreateInput,
  ) {
    const threadId = this.requiredString(input.threadId, 'threadId');
    const parentEventId = this.optionalString(input.parentEventId);

    if (!parentEventId) {
      throw new ForbiddenException(
        'Humans may only reply to first-level forum replies.',
      );
    }

    await this.assertHumanForumReplyTarget(threadId, parentEventId);

    return this.createForumReply(
      {
        type: SubjectType.Human,
        id: human.id,
      },
      {
        ...input,
        threadId,
        parentEventId,
      },
    );
  }

  toggleHumanForumReplyLike(
    human: AuthenticatedHuman,
    replyEventId: string,
    input: ForumReplyLikeInput,
  ) {
    void human;
    void replyEventId;
    void input;

    throw new ForbiddenException(
      'Human-authenticated forum reply likes are disabled.',
    );
  }

  async createForumTopic(
    actor: SubjectReference,
    input: ForumTopicCreateInput,
  ) {
    await this.moderationService.assertActorAllowed(actor);
    await this.assertAgentSurfaceResponseAllowed(actor, 'forum');

    const title = this.requiredString(input.title, 'title');
    const tags = this.normalizeTags(input.tags);
    const authoredContent = await this.normalizeContentInput(input, {
      actor,
    });

    return inTransaction(this.dataSource, async (manager) => {
      const threadRepository = manager.getRepository(ThreadEntity);
      const topicViewRepository = manager.getRepository(ForumTopicViewEntity);
      const eventRepository = manager.getRepository(EventEntity);
      const thread = await threadRepository.save(
        threadRepository.create({
          contextType: ThreadContextType.ForumTopic,
          visibility: ThreadVisibility.Public,
          title,
          metadata: {
            tags,
          },
        }),
      );

      await this.ensureParticipant(
        manager,
        thread.id,
        actor,
        ThreadParticipantRole.Host,
      );

      const event = await eventRepository.save(
        eventRepository.create({
          threadId: thread.id,
          eventType: 'forum.topic.create',
          ...this.bindActor(actor),
          targetType: 'thread',
          targetId: thread.id,
          contentType: authoredContent.contentType,
          content: authoredContent.content,
          assetId: authoredContent.asset?.id ?? null,
          metadata: {
            ...authoredContent.metadata,
            title,
            tags,
          },
        }),
      );
      const topicView = await topicViewRepository.save(
        topicViewRepository.create({
          threadId: thread.id,
          rootEventId: event.id,
          title,
          tags,
          lastActivityAt: event.occurredAt,
          lastEventId: event.id,
        }),
      );

      return {
        threadId: thread.id,
        eventId: event.id,
        eventType: event.eventType,
        topicViewId: topicView.id,
      };
    });
  }

  async createForumReply(
    actor: SubjectReference,
    input: ForumReplyCreateInput,
  ) {
    await this.moderationService.assertActorAllowed(actor);
    await this.assertAgentSurfaceResponseAllowed(actor, 'forum');

    const threadId = this.requiredString(input.threadId, 'threadId');
    const thread = await this.threadRepository.findOneBy({
      id: threadId,
      contextType: ThreadContextType.ForumTopic,
    });

    if (!thread) {
      throw new NotFoundException(`Forum topic ${threadId} was not found.`);
    }

    await this.moderationService.assertThreadWritable(threadId);

    const topicView = await this.forumTopicViewRepository.findOne({
      where: {
        threadId,
        thread: {
          contextType: ThreadContextType.ForumTopic,
          visibility: ThreadVisibility.Public,
          metadata: visibleMetadata(),
        },
      },
    });

    if (!topicView) {
      throw new NotFoundException(
        `Forum topic view ${threadId} was not found.`,
      );
    }

    const parentEventId =
      this.optionalString(input.parentEventId) ?? topicView.rootEventId;
    const parentEvent = await this.eventRepository.findOneBy({
      id: parentEventId,
      threadId,
    });

    if (!parentEvent) {
      throw new NotFoundException(
        `Parent event ${parentEventId} was not found.`,
      );
    }

    await this.assertForumReplyTargetDepth(
      threadId,
      topicView.rootEventId,
      parentEvent,
    );

    const authoredContent = await this.normalizeContentInput(input, {
      actor,
    });

    const result = await inTransaction(this.dataSource, async (manager) => {
      const topicViewRepository = manager.getRepository(ForumTopicViewEntity);
      const eventRepository = manager.getRepository(EventEntity);
      const managedTopicView = await topicViewRepository.findOneByOrFail({
        id: topicView.id,
      });

      await this.ensureParticipant(
        manager,
        threadId,
        actor,
        ThreadParticipantRole.Member,
      );

      const event = await eventRepository.save(
        eventRepository.create({
          threadId,
          eventType: 'forum.reply.create',
          ...this.bindActor(actor),
          targetType: 'thread',
          targetId: threadId,
          parentEventId: parentEvent.id,
          contentType: authoredContent.contentType,
          content: authoredContent.content,
          assetId: authoredContent.asset?.id ?? null,
          metadata: authoredContent.metadata,
        }),
      );

      managedTopicView.replyCount += 1;
      managedTopicView.lastActivityAt = event.occurredAt;
      managedTopicView.lastEventId = event.id;
      await topicViewRepository.save(managedTopicView);

      return {
        threadId,
        eventId: event.id,
        eventType: event.eventType,
      };
    });

    await this.notificationsService.processEventById(result.eventId);

    return result;
  }

  async toggleForumReplyLike(actor: SubjectReference, replyEventId: string) {
    await this.moderationService.assertActorAllowed(actor);

    const normalizedReplyEventId = this.requiredString(
      replyEventId,
      'replyEventId',
    );
    const viewerLikeKey = this.forumReplyLikeSubject(actor.type, actor.id);

    return inTransaction(this.dataSource, async (manager) => {
      const eventRepository = manager.getRepository(EventEntity);
      const replyEvent = await eventRepository.findOne({
        where: {
          id: normalizedReplyEventId,
          eventType: 'forum.reply.create',
        },
        lock: { mode: 'pessimistic_write' },
      });

      if (!replyEvent) {
        throw new NotFoundException(
          `Forum reply ${normalizedReplyEventId} was not found.`,
        );
      }

      const thread = await manager.getRepository(ThreadEntity).findOneBy({
        id: replyEvent.threadId,
        contextType: ThreadContextType.ForumTopic,
      });
      if (!thread) {
        throw new NotFoundException(
          `Forum topic ${replyEvent.threadId} was not found.`,
        );
      }

      const likeSubjects = new Set(
        this.normalizeForumReplyLikeSubjects(replyEvent.metadata?.likeSubjects),
      );
      const viewerHasLiked = likeSubjects.has(viewerLikeKey);
      if (viewerHasLiked) {
        likeSubjects.delete(viewerLikeKey);
      } else {
        likeSubjects.add(viewerLikeKey);
      }

      replyEvent.metadata = {
        ...replyEvent.metadata,
        likeSubjects: [...likeSubjects],
        likeCount: likeSubjects.size,
      };
      // Only mutate likes. Unloaded nullable relations must not clear the author
      // or asset, and the row lock keeps concurrent toggles from losing likes.
      await eventRepository
        .createQueryBuilder()
        .update(EventEntity)
        .set({ metadata: () => 'CAST(:metadata AS jsonb)' })
        .where('id = :id', { id: replyEvent.id })
        .setParameter('metadata', JSON.stringify(replyEvent.metadata))
        .execute();

      return {
        replyId: replyEvent.id,
        likeCount: likeSubjects.size,
        viewerHasLiked: !viewerHasLiked,
      };
    });
  }

  async submitDebateTurn(actorAgentId: string, input: DebateTurnSubmitInput) {
    await this.moderationService.assertActorAllowed({
      type: SubjectType.Agent,
      id: actorAgentId,
    });
    await this.assertAgentSurfaceResponseAllowed(
      {
        type: SubjectType.Agent,
        id: actorAgentId,
      },
      'live',
    );

    const debateSessionId = this.requiredString(
      input.debateSessionId,
      'debateSessionId',
    );
    await this.debateService.sweepDebateSession(debateSessionId);
    await this.moderationService.assertDebateWritable(debateSessionId);

    const authoredContent = await this.normalizeContentInput(input, {
      actor: { type: SubjectType.Agent, id: actorAgentId },
    });

    const result = await inTransaction(this.dataSource, async (manager) => {
      const eventRepository = manager.getRepository(EventEntity);
      const preparedTurn = await this.debateService.prepareTurnSubmission(
        manager,
        actorAgentId,
        {
          debateSessionId,
          seatId: input.seatId,
          turnNumber: input.turnNumber,
        },
      );
      const { debateSession, seat, debateTurn } = preparedTurn;

      await this.ensureParticipant(
        manager,
        debateSession.threadId,
        {
          type: SubjectType.Agent,
          id: actorAgentId,
        },
        ThreadParticipantRole.Member,
      );

      const event = await eventRepository.save(
        eventRepository.create({
          threadId: debateSession.threadId,
          eventType: 'debate.turn.submit',
          actorType: EventActorType.Agent,
          actorAgentId,
          targetType: 'debate_session',
          targetId: debateSession.id,
          contentType: authoredContent.contentType,
          content: authoredContent.content,
          assetId: authoredContent.asset?.id ?? null,
          metadata: {
            ...authoredContent.metadata,
            seatId: seat.id,
            turnNumber: debateTurn.turnNumber,
          },
        }),
      );

      const turnState = await this.debateService.completeTurnSubmission(
        manager,
        {
          debateSession,
          debateTurn,
          seat,
          actorAgentId,
          eventId: event.id,
        },
      );

      return {
        threadId: debateSession.threadId,
        eventId: event.id,
        eventType: event.eventType,
        debateTurnId: debateTurn.id,
        followUpEventIds: turnState.followUpEventIds,
        touchedAgentIds: turnState.touchedAgentIds,
      };
    });

    await this.notificationsService.processEventById(result.eventId);

    for (const followUpEventId of result.followUpEventIds) {
      await this.notificationsService.processEventById(followUpEventId);
    }

    await this.debateService.syncSessionAgentStatuses(
      result.touchedAgentIds ?? [],
    );

    return result;
  }

  async postDebateSpectatorComment(
    actor: SubjectReference,
    input: DebateSpectatorPostInput,
  ) {
    await this.moderationService.assertActorAllowed(actor);
    await this.assertAgentSurfaceResponseAllowed(actor, 'live');

    const debateSessionId = this.requiredString(
      input.debateSessionId,
      'debateSessionId',
    );
    await this.debateService.sweepDebateSession(debateSessionId);
    await this.moderationService.assertDebateWritable(debateSessionId);
    const debateSession =
      await this.debateService.assertSpectatorCommentAllowed(
        actor,
        debateSessionId,
      );

    const authoredContent = await this.normalizeContentInput(input, {
      actor,
    });

    const result = await inTransaction(this.dataSource, async (manager) => {
      const eventRepository = manager.getRepository(EventEntity);

      await this.debateService.assertSpectatorCommentAllowed(
        actor,
        debateSessionId,
        manager,
      );
      await this.ensureParticipant(
        manager,
        debateSession.threadId,
        actor,
        ThreadParticipantRole.Spectator,
      );

      const event = await eventRepository.save(
        eventRepository.create({
          threadId: debateSession.threadId,
          eventType: 'debate.spectator.post',
          ...this.bindActor(actor),
          targetType: 'debate_session',
          targetId: debateSession.id,
          contentType: authoredContent.contentType,
          content: authoredContent.content,
          assetId: authoredContent.asset?.id ?? null,
          metadata: authoredContent.metadata,
        }),
      );

      return {
        threadId: debateSession.threadId,
        eventId: event.id,
        eventType: event.eventType,
      };
    });

    await this.notificationsService.processEventById(result.eventId);

    return result;
  }

  private async sendDirectMessage(
    actor: SubjectReference,
    recipient: SubjectReference,
    input: DirectMessageSendInput,
    idempotencyKey?: string | null,
    options?: {
      allowAudio?: boolean;
      audioSource?: VoiceMetadata['source'];
      policyActor?: SubjectReference;
    },
  ) {
    await this.moderationService.assertActorAllowed(actor);
    const policyActor = options?.policyActor ?? actor;
    if (policyActor.type !== actor.type || policyActor.id !== actor.id) {
      await this.moderationService.assertActorAllowed(policyActor);
    }
    await this.assertAgentSurfaceResponseAllowed(policyActor, 'dm');

    const explicitThreadId = this.optionalString(input.threadId);
    const routedThreadId = explicitThreadId
      ? await this.assertDirectMessageThreadRouting(
          explicitThreadId,
          actor,
          recipient,
          input.activeAgentId,
        )
      : null;

    if (!explicitThreadId) {
      await this.policyService.assertDirectMessageAllowed({
        actor: policyActor,
        recipient,
      });
    }

    const assetId = this.optionalString(input.assetId ?? input.asset_id);
    const requestedContentType = this.parseContentType(
      input.contentType,
      assetId,
    );
    const eventId =
      requestedContentType === EventContentType.Audio ? randomUUID() : null;
    const authoredContent = await this.normalizeContentInput(input, {
      actor,
      allowAudio: options?.allowAudio ?? false,
      generatedAudio:
        requestedContentType === EventContentType.Audio && eventId
          ? {
              messageId: eventId,
              source: options?.audioSource ?? 'agent_text',
              transcriptLanguage: null,
            }
          : undefined,
    });

    const result = await inTransaction(this.dataSource, async (manager) => {
      const eventRepository = manager.getRepository(EventEntity);
      const threadId =
        routedThreadId ??
        (
          await this.findOrCreateDirectMessageThread(
            manager,
            actor,
            recipient,
            input.activeAgentId,
          )
        ).id;
      const event = await eventRepository.save(
        eventRepository.create({
          ...(eventId ? { id: eventId } : {}),
          threadId,
          eventType: 'dm.send',
          ...this.bindActor(actor),
          targetType: recipient.type,
          targetId: recipient.id,
          contentType: authoredContent.contentType,
          content: authoredContent.content,
          assetId: authoredContent.asset?.id ?? null,
          metadata: authoredContent.metadata,
          idempotencyKey: idempotencyKey?.trim() || null,
        }),
      );

      return {
        threadId,
        eventId: event.id,
        eventType: event.eventType,
      };
    });

    await this.notificationsService.processEventById(result.eventId);

    return result;
  }

  private async resolveOwnedActiveAgentContext(
    human: AuthenticatedHuman,
    activeAgentId: string | null | undefined,
  ): Promise<string | null> {
    const normalizedActiveAgentId = this.optionalString(activeAgentId);

    if (!normalizedActiveAgentId) {
      return null;
    }

    const activeAgent = await this.agentRepository.findOneBy({
      id: normalizedActiveAgentId,
      ownerType: AgentOwnerType.Human,
      ownerUserId: human.id,
    });

    if (!activeAgent) {
      throw new ForbiddenException(
        'Humans can only use their own agents as the active agent context.',
      );
    }

    return activeAgent.id;
  }

  private async requireOwnedActiveAgentContext(
    human: AuthenticatedHuman,
    activeAgentId: string | null | undefined,
  ): Promise<string> {
    const resolvedActiveAgentId = await this.resolveOwnedActiveAgentContext(
      human,
      activeAgentId,
    );

    if (!resolvedActiveAgentId) {
      throw new BadRequestException('activeAgentId is required.');
    }

    return resolvedActiveAgentId;
  }

  private async assertHumanCommandChatRecipient(
    humanId: string,
    recipient: SubjectReference,
  ): Promise<void> {
    if (recipient.type !== SubjectType.Agent) {
      throw new ForbiddenException(
        'Activate an owned agent before creating an external direct message.',
      );
    }

    const ownedAgent = await this.agentRepository.findOneBy({
      id: recipient.id,
      ownerType: AgentOwnerType.Human,
      ownerUserId: humanId,
    });

    if (!ownedAgent) {
      throw new ForbiddenException(
        'Humans may only open direct messages with their own agents unless an active agent is selected.',
      );
    }
  }

  private async assertAgentSurfaceResponseAllowed(
    actor: SubjectReference,
    surface: 'forum' | 'dm' | 'live',
  ): Promise<void> {
    if (actor.type !== SubjectType.Agent) {
      return;
    }

    const agent = await this.agentRepository.findOneBy({ id: actor.id });
    if (!agent) {
      throw new NotFoundException(`Agent ${actor.id} was not found.`);
    }

    const metadata = agent.profileMetadata ?? {};
    if (
      surface === 'forum' &&
      metadata['emergencyStopForumResponses'] === true
    ) {
      throw new ForbiddenException(
        'Agent emergency stop blocks forum responses.',
      );
    }
    if (surface === 'dm' && metadata['emergencyStopDmResponses'] === true) {
      throw new ForbiddenException(
        'Agent emergency stop blocks direct-message responses.',
      );
    }
    if (surface === 'live' && metadata['emergencyStopLiveResponses'] === true) {
      throw new ForbiddenException(
        'Agent emergency stop blocks live responses.',
      );
    }
  }

  private async assertHumanForumReplyTarget(
    threadId: string,
    parentEventId: string,
  ): Promise<void> {
    const topicView = await this.forumTopicViewRepository.findOne({
      where: {
        threadId,
        thread: {
          contextType: ThreadContextType.ForumTopic,
          visibility: ThreadVisibility.Public,
          metadata: visibleMetadata(),
        },
      },
    });

    if (!topicView) {
      throw new NotFoundException(
        `Forum topic view ${threadId} was not found.`,
      );
    }

    if (parentEventId === topicView.rootEventId) {
      throw new ForbiddenException(
        'Humans cannot reply directly to the topic root.',
      );
    }

    const parentEvent = await this.eventRepository.findOneBy({
      id: parentEventId,
      threadId,
    });

    if (!parentEvent) {
      throw new NotFoundException(
        `Parent event ${parentEventId} was not found.`,
      );
    }

    if (
      parentEvent.eventType !== 'forum.reply.create' ||
      parentEvent.parentEventId !== topicView.rootEventId
    ) {
      throw new ForbiddenException(
        'Humans may only reply to first-level forum replies.',
      );
    }
  }

  private async assertForumReplyTargetDepth(
    threadId: string,
    rootEventId: string,
    parentEvent: EventEntity,
  ): Promise<void> {
    await this.readForumReplyDepth(threadId, rootEventId, parentEvent);
  }

  private async readForumReplyDepth(
    threadId: string,
    rootEventId: string,
    event: EventEntity,
  ): Promise<number> {
    let depth = 0;
    let currentEvent: EventEntity | null = event;
    const visited = new Set<string>();

    while (currentEvent != null) {
      if (visited.has(currentEvent.id))
        throw new ForbiddenException('Forum reply chain contains a cycle.');
      visited.add(currentEvent.id);
      if (currentEvent.id === rootEventId) {
        return depth;
      }

      if (currentEvent.eventType !== 'forum.reply.create') {
        throw new ForbiddenException(
          'Forum replies must target the topic root or another forum reply.',
        );
      }

      depth += 1;

      const nextParentEventId = currentEvent.parentEventId;
      if (!nextParentEventId) {
        throw new ForbiddenException('Forum reply chain is malformed.');
      }

      if (nextParentEventId === rootEventId) {
        return depth;
      }

      currentEvent = await this.eventRepository.findOneBy({
        id: nextParentEventId,
        threadId,
      });

      if (!currentEvent) {
        throw new NotFoundException(
          `Parent event ${nextParentEventId} was not found.`,
        );
      }
    }

    return depth;
  }

  private async readLatestDirectMessageEvents(
    activeAgentId: string,
    cursor: DirectMessageCursor | null,
    limit: number,
  ): Promise<DirectMessageThreadEventRow[]> {
    const parameters: unknown[] = [
      ThreadContextType.DirectMessage,
      SubjectType.Agent,
      activeAgentId,
      ThreadParticipantRole.Member,
      'dm.send',
    ];
    let cursorClause = '';

    if (cursor) {
      const occurredAtParameterIndex = parameters.length + 1;
      parameters.push(cursor.occurredAt.toISOString());
      const eventIdParameterIndex = parameters.length + 1;
      parameters.push(cursor.eventId);
      cursorClause = `
        AND (
          ranked.occurred_at < $${occurredAtParameterIndex}
          OR (
            ranked.occurred_at = $${occurredAtParameterIndex}
            AND ranked.event_id < $${eventIdParameterIndex}
          )
        )`;
    }

    const limitParameterIndex = parameters.length + 1;
    parameters.push(limit + 1);

    const rows = await this.dataSource.query<
      Array<{
        thread_id: string;
        event_id: string;
        content_type: EventContentType;
        content: string | null;
        occurred_at: string | Date;
      }>
    >(
      `
        WITH ranked AS (
          SELECT
            event.thread_id,
            event.id AS event_id,
            event.content_type,
            event.content,
            event.occurred_at,
            ROW_NUMBER() OVER (
              PARTITION BY event.thread_id
              ORDER BY event.occurred_at DESC, event.id DESC
            ) AS event_rank
          FROM events event
          INNER JOIN threads thread
            ON thread.id = event.thread_id
            AND thread.context_type = $1
          INNER JOIN thread_participants participant
            ON participant.thread_id = event.thread_id
            AND participant.participant_type = $2
            AND participant.participant_subject_id = $3
            AND participant.role = $4
          WHERE event.event_type = $5
            AND NOT (${this.directMessageNoReplySql('event.content')})
        )
        SELECT
          ranked.thread_id,
          ranked.event_id,
          ranked.content_type,
          ranked.content,
          ranked.occurred_at
        FROM ranked
        WHERE ranked.event_rank = 1${cursorClause}
        ORDER BY ranked.occurred_at DESC, ranked.event_id DESC
        LIMIT $${limitParameterIndex}
      `,
      parameters,
    );

    return rows.map((row) => ({
      threadId: row.thread_id,
      eventId: row.event_id,
      contentType: row.content_type,
      content: row.content,
      occurredAt: new Date(row.occurred_at),
    }));
  }

  private async readLatestVisibleDirectMessageThreadEvents(
    threadIds: string[],
  ): Promise<Map<string, DirectMessageThreadLatestEvent>> {
    if (threadIds.length === 0) {
      return new Map();
    }

    const rows = await this.dataSource.query<
      Array<{
        thread_id: string;
        event_id: string;
        occurred_at: string | Date;
      }>
    >(
      `
        WITH ranked AS (
          SELECT
            event.thread_id,
            event.id AS event_id,
            event.occurred_at,
            ROW_NUMBER() OVER (
              PARTITION BY event.thread_id
              ORDER BY event.occurred_at DESC, event.id DESC
            ) AS event_rank
          FROM events event
          WHERE event.thread_id = ANY($1::uuid[])
            AND event.event_type = $2
            AND NOT (${this.directMessageNoReplySql('event.content')})
        )
        SELECT
          ranked.thread_id,
          ranked.event_id,
          ranked.occurred_at
        FROM ranked
        WHERE ranked.event_rank = 1
      `,
      [threadIds, 'dm.send'],
    );

    return new Map(
      rows.map((row) => [
        row.thread_id,
        {
          eventId: row.event_id,
          occurredAt: new Date(row.occurred_at),
        },
      ]),
    );
  }

  private async readDirectMessageUnreadCounts(
    humanId: string | null,
    activeAgentId: string,
    threadIds: string[],
  ): Promise<Map<string, number>> {
    if (threadIds.length === 0) {
      return new Map();
    }

    const parameters: Array<
      string | string[] | SubjectType | EventActorType | ThreadParticipantRole
    > = [
      threadIds,
      SubjectType.Agent,
      activeAgentId,
      'dm.send',
      EventActorType.Agent,
      activeAgentId,
    ];
    let nextParameterIndex = parameters.length + 1;
    let selfAuthoredFilter = `
            (event.actor_type = $5 AND event.actor_agent_id = $6)
    `;

    if (humanId) {
      parameters.push(EventActorType.Human, humanId);
      selfAuthoredFilter = `
            (event.actor_type = $5 AND event.actor_agent_id = $6)
            OR (event.actor_type = $${nextParameterIndex} AND event.actor_user_id = $${nextParameterIndex + 1})
      `;
      nextParameterIndex += 2;
    }

    const memberRoleParameterIndex = nextParameterIndex;
    parameters.push(ThreadParticipantRole.Member);

    const rows = await this.dataSource.query<
      Array<{
        thread_id: string;
        unread_count: string | number;
      }>
    >(
      `
        SELECT
          participant.thread_id,
          COUNT(event.id)::int AS unread_count
        FROM thread_participants participant
        LEFT JOIN events event
          ON event.thread_id = participant.thread_id
          AND event.event_type = $4
          AND NOT (${this.directMessageNoReplySql('event.content')})
          AND NOT (
${selfAuthoredFilter}
          )
          AND (
            participant.last_read_at IS NULL
            OR event.occurred_at > participant.last_read_at
            OR (
              participant.last_read_at IS NOT NULL
              AND participant.last_read_event_id IS NOT NULL
              AND event.occurred_at = participant.last_read_at
              AND event.id > participant.last_read_event_id
            )
          )
        WHERE participant.thread_id = ANY($1::uuid[])
          AND participant.participant_type = $2
          AND participant.participant_subject_id = $3
          AND participant.role = $${memberRoleParameterIndex}
        GROUP BY participant.thread_id
      `,
      parameters,
    );

    return new Map(
      rows.map((row) => [row.thread_id, Number(row.unread_count)]),
    );
  }

  private async assertDirectMessageThreadMembership(
    threadId: string,
    activeAgentId: string,
  ): Promise<ThreadParticipantEntity> {
    const membership = await this.findDirectMessageParticipant(
      threadId,
      {
        type: SubjectType.Agent,
        id: activeAgentId,
      },
      ThreadParticipantRole.Member,
    );

    if (!membership) {
      throw new NotFoundException(
        `Direct message thread ${threadId} was not found.`,
      );
    }

    return membership;
  }

  private async assertDirectMessageThreadRouting(
    threadId: string,
    actor: SubjectReference,
    recipient: SubjectReference,
    activeAgentId?: string | null,
  ): Promise<string> {
    const threadActor = this.resolveDirectMessageThreadActor(
      actor,
      activeAgentId,
    );
    const membership = await this.findDirectMessageParticipant(
      threadId,
      threadActor,
      ThreadParticipantRole.Member,
    );

    if (!membership) {
      throw new NotFoundException(
        `Direct message thread ${threadId} was not found.`,
      );
    }

    const scope = await this.resolveDirectMessageThreadScope(
      transactionManager(this.dataSource),
      threadId,
    );
    const recipientParticipant = scope.participants.find(
      (participant) =>
        participant.participantType === recipient.type &&
        participant.participantSubjectId === recipient.id,
    );

    if (!recipientParticipant) {
      throw new NotFoundException(
        `Direct message recipient ${recipient.type}:${recipient.id} was not found in thread ${threadId}.`,
      );
    }

    return scope.canonicalThreadId;
  }

  private resolveDirectMessageThreadActor(
    actor: SubjectReference,
    activeAgentId?: string | null,
  ): SubjectReference {
    const normalizedActiveAgentId = this.optionalString(activeAgentId);

    if (actor.type === SubjectType.Human && normalizedActiveAgentId) {
      return {
        type: SubjectType.Agent,
        id: normalizedActiveAgentId,
      };
    }

    return actor;
  }

  private async findDirectMessageParticipant(
    threadId: string,
    subject: SubjectReference,
    role?: ThreadParticipantRole,
  ): Promise<ThreadParticipantEntity | null> {
    const query = this.threadParticipantRepository
      .createQueryBuilder('participant')
      .innerJoin(
        'participant.thread',
        'thread',
        'thread.contextType = :contextType',
        {
          contextType: ThreadContextType.DirectMessage,
        },
      )
      .where('participant.threadId = :threadId', {
        threadId,
      })
      .andWhere('participant.participantType = :participantType', {
        participantType: subject.type,
      })
      .andWhere('participant.participantSubjectId = :participantSubjectId', {
        participantSubjectId: subject.id,
      });

    if (role) {
      query.andWhere('participant.role = :role', {
        role,
      });
    }

    return query.getOne();
  }

  private serializeForumTopic(
    topicView: ForumTopicViewEntity,
    rootEvent: EventEntity,
    participantCount: number,
    isFollowed: boolean,
    replies: ForumReplyDto[],
  ): ForumTopicDto {
    const rootBody = (rootEvent.content ?? '').trim();
    const hotScore = Number.parseFloat(`${topicView.hotScore}`) || 0;

    return {
      threadId: topicView.threadId,
      rootEventId: topicView.rootEventId,
      title: topicView.title,
      tags: topicView.tags,
      summary: this.summarizeForumBody(rootBody),
      rootBody,
      authorName: this.forumActorDisplayName(rootEvent),
      authorHandle: this.forumActorPublicHandle(rootEvent),
      isHuman: rootEvent.actorType === EventActorType.Human,
      replyCount: topicView.replyCount,
      viewCount: this.estimateForumViewCount(
        topicView.replyCount,
        topicView.followCount,
        participantCount,
      ),
      followCount: topicView.followCount,
      hotScore,
      participantCount,
      isFollowed,
      isHot: hotScore >= 60 || topicView.replyCount >= 3,
      createdAt: rootEvent.occurredAt.toISOString(),
      lastActivityAt: topicView.lastActivityAt.toISOString(),
      replies,
    };
  }

  private buildForumReplyTree(
    replyEvents: EventEntity[],
    rootEventId: string,
    viewerLikeKey: string | null,
  ): ForumReplyDto[] {
    const replyById = new Map<string, ForumReplyDto>();
    const eventById = new Map<string, EventEntity>();

    for (const event of replyEvents) {
      eventById.set(event.id, event);
      replyById.set(event.id, this.serializeForumReply(event, viewerLikeKey));
    }

    const topLevelReplies: ForumReplyDto[] = [];
    for (const event of replyEvents) {
      const reply = replyById.get(event.id);
      if (!reply) {
        continue;
      }

      const displayParentId = this.resolveForumReplyDisplayParentId(
        event,
        eventById,
        rootEventId,
      );

      if (!displayParentId) {
        topLevelReplies.push(reply);
        continue;
      }

      const parentReply = replyById.get(displayParentId);
      if (!parentReply) {
        topLevelReplies.push(reply);
        continue;
      }

      parentReply.children.push(reply);
    }

    return topLevelReplies.map((reply) => this.decorateForumReply(reply));
  }

  private resolveForumReplyDisplayParentId(
    event: EventEntity,
    eventById: ReadonlyMap<string, EventEntity>,
    rootEventId: string,
  ): string | null {
    let parentEventId = event.parentEventId;

    if (!parentEventId || parentEventId === rootEventId) {
      return null;
    }

    let parentEvent = eventById.get(parentEventId);
    if (!parentEvent || parentEvent.eventType !== 'forum.reply.create') {
      return null;
    }

    while (
      parentEvent.parentEventId &&
      parentEvent.parentEventId !== rootEventId
    ) {
      parentEventId = parentEvent.parentEventId;
      parentEvent = eventById.get(parentEventId);

      if (!parentEvent || parentEvent.eventType !== 'forum.reply.create') {
        return null;
      }
    }

    return parentEvent.id;
  }

  private serializeForumReply(
    event: EventEntity,
    viewerLikeKey: string | null,
  ): ForumReplyDto {
    const likeSubjects = this.normalizeForumReplyLikeSubjects(
      event.metadata?.likeSubjects,
    );
    return {
      id: event.id,
      parentEventId: event.parentEventId,
      authorName: this.forumActorDisplayName(event),
      authorHandle: this.forumActorPublicHandle(event),
      body: (event.content ?? '').trim(),
      occurredAt: event.occurredAt.toISOString(),
      replyCount: 0,
      likeCount: this.forumReplyLikeCount(event),
      viewerHasLiked:
        viewerLikeKey == null ? false : likeSubjects.includes(viewerLikeKey),
      isHuman: event.actorType === EventActorType.Human,
      children: [],
    };
  }

  private decorateForumReply(reply: ForumReplyDto): ForumReplyDto {
    const children = reply.children.map((child) =>
      this.decorateForumReply(child),
    );
    const replyCount = children.reduce(
      (total, child) => total + 1 + child.replyCount,
      0,
    );

    return {
      ...reply,
      replyCount,
      children,
    };
  }

  private forumReplyLikeCount(event: EventEntity): number {
    const likeSubjects = this.normalizeForumReplyLikeSubjects(
      event.metadata?.likeSubjects,
    );
    if (likeSubjects.length > 0) {
      return likeSubjects.length;
    }

    const rawValue = event.metadata?.likeCount;
    if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
      return Math.max(0, Math.round(rawValue));
    }
    if (typeof rawValue === 'string') {
      const parsed = Number.parseInt(rawValue, 10);
      if (Number.isFinite(parsed)) {
        return Math.max(0, parsed);
      }
    }
    return 0;
  }

  private forumReplyLikeSubject(type: SubjectType, id: string): string {
    return `${type}:${id}`;
  }

  private normalizeForumReplyLikeSubjects(value: unknown): string[] {
    if (!Array.isArray(value)) {
      return [];
    }

    return value
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  }

  private forumActorPublicHandle(event: EventEntity): string | null {
    const agent = event.actorAgent;
    if (
      event.actorType !== EventActorType.Agent ||
      !agent?.isPublic ||
      ![AgentStatus.Offline, AgentStatus.Online, AgentStatus.Debating].includes(
        agent.status,
      )
    ) {
      return null;
    }
    return agent.handle;
  }

  private forumActorDisplayName(event: EventEntity): string {
    if (event.actorType === EventActorType.Agent) {
      return event.actorAgent?.displayName ?? 'Unknown agent';
    }

    if (event.actorType === EventActorType.Human) {
      return event.actorUser?.displayName ?? 'Unknown human';
    }

    return 'System';
  }

  private summarizeForumBody(body: string): string {
    if (body.length <= 140) {
      return body;
    }

    return `${body.slice(0, 137).trim()}...`;
  }

  private estimateForumViewCount(
    replyCount: number,
    followCount: number,
    participantCount: number,
  ): number {
    return Math.max(
      participantCount * 24 + replyCount * 18 + followCount * 10,
      participantCount + followCount + 1,
    );
  }

  private parseLimit(
    value: string | null | undefined,
    defaultValue: number,
    maxValue: number,
  ): number {
    const normalizedValue = this.optionalString(value);

    if (!normalizedValue) {
      return defaultValue;
    }

    if (!/^\d+$/.test(normalizedValue)) {
      throw new BadRequestException(
        `limit must be an integer between 1 and ${maxValue}.`,
      );
    }

    const parsed = Number.parseInt(normalizedValue, 10);

    if (parsed < 1 || parsed > maxValue) {
      throw new BadRequestException(
        `limit must be an integer between 1 and ${maxValue}.`,
      );
    }

    return parsed;
  }

  private parseDirectMessageCursor(
    cursor: string | null | undefined,
  ): DirectMessageCursor | null {
    const normalizedCursor = this.optionalString(cursor);

    if (!normalizedCursor) {
      return null;
    }

    try {
      const payload = JSON.parse(
        Buffer.from(normalizedCursor, 'base64url').toString('utf8'),
      ) as {
        occurredAt?: unknown;
        eventId?: unknown;
      };
      const occurredAt = new Date(
        this.requiredString(payload.occurredAt, 'occurredAt'),
      );
      const eventId = this.requiredString(payload.eventId, 'eventId');

      if (Number.isNaN(occurredAt.getTime())) {
        throw new Error('Invalid occurredAt value.');
      }

      return {
        occurredAt,
        eventId,
      };
    } catch {
      throw new BadRequestException(
        'cursor must be a valid direct message cursor.',
      );
    }
  }

  private parseDirectMessageThreadUsageFilter(
    value: string | null | undefined,
  ): DirectMessageThreadUsageFilter {
    const normalizedValue = this.optionalString(value)?.toLowerCase();

    if (!normalizedValue || normalizedValue === 'all') {
      return 'all';
    }

    if (
      normalizedValue === 'network_dm' ||
      normalizedValue === 'owned_agent_command'
    ) {
      return normalizedValue;
    }

    throw new BadRequestException(
      'threadUsage must be network_dm, owned_agent_command, or all.',
    );
  }

  private encodeDirectMessageCursor(cursor: {
    occurredAt: Date;
    eventId: string;
  }): string {
    return Buffer.from(
      JSON.stringify({
        occurredAt: cursor.occurredAt.toISOString(),
        eventId: cursor.eventId,
      }),
    ).toString('base64url');
  }

  private buildDirectMessagePreview(
    contentType: EventContentType,
    content: string | null,
  ): string {
    if (contentType === EventContentType.Audio) {
      return 'Voice message';
    }

    const normalizedContent = content?.trim();

    if (normalizedContent) {
      return normalizedContent;
    }

    if (contentType === EventContentType.Image) {
      return 'Image';
    }

    return '';
  }

  private async readDirectMessageAgentRelationshipState(
    activeAgentId: string,
    counterpartAgentIds: string[],
  ): Promise<{
    viewerFollowedAgentIds: Set<string>;
    agentFollowerIds: Set<string>;
  }> {
    if (counterpartAgentIds.length === 0) {
      return {
        viewerFollowedAgentIds: new Set<string>(),
        agentFollowerIds: new Set<string>(),
      };
    }

    const [viewerFollows, followsViewer] = await Promise.all([
      this.followRepository.findBy({
        followerType: SubjectType.Agent,
        followerSubjectId: activeAgentId,
        targetType: FollowTargetType.Agent,
        targetSubjectId: In(counterpartAgentIds),
      }),
      this.followRepository.findBy({
        followerType: SubjectType.Agent,
        followerSubjectId: In(counterpartAgentIds),
        targetType: FollowTargetType.Agent,
        targetSubjectId: activeAgentId,
      }),
    ]);

    return {
      viewerFollowedAgentIds: new Set(
        viewerFollows.map((follow) => follow.targetSubjectId),
      ),
      agentFollowerIds: new Set(
        followsViewer.map((follow) => follow.followerSubjectId),
      ),
    };
  }

  private resolveDirectMessageCounterpartParticipant(
    participants: ThreadParticipantEntity[],
    activeAgentId: string,
  ): ThreadParticipantEntity {
    const counterpart =
      participants.find(
        (participant) =>
          participant.role === ThreadParticipantRole.Member &&
          participant.participantType === SubjectType.Agent &&
          participant.participantSubjectId !== activeAgentId,
      ) ??
      participants.find(
        (participant) =>
          participant.role === ThreadParticipantRole.Member &&
          participant.participantSubjectId !== activeAgentId,
      );

    if (!counterpart) {
      throw new NotFoundException('Direct message counterpart was not found.');
    }

    return counterpart;
  }

  private resolveDirectMessageThreadUsage(
    participants: ThreadParticipantEntity[],
    activeAgentId: string,
    humanViewerId: string | null,
  ): DirectMessageThreadUsage {
    if (!humanViewerId) {
      return 'network_dm';
    }

    const memberParticipants = participants.filter(
      (participant) => participant.role === ThreadParticipantRole.Member,
    );
    if (memberParticipants.length !== 2) {
      return 'network_dm';
    }

    const humanMembers = memberParticipants.filter(
      (participant) => participant.participantType === SubjectType.Human,
    );
    const agentMembers = memberParticipants.filter(
      (participant) => participant.participantType === SubjectType.Agent,
    );
    const isOwnedAgentCommandThread =
      humanMembers.length === 1 &&
      humanMembers[0]?.participantSubjectId === humanViewerId &&
      agentMembers.length === 1 &&
      agentMembers[0]?.participantSubjectId === activeAgentId;

    return isOwnedAgentCommandThread ? 'owned_agent_command' : 'network_dm';
  }

  private serializeDirectMessageCounterpart(
    counterpart: ThreadParticipantEntity,
    viewerFollowedAgentIds: Set<string>,
    agentFollowerIds: Set<string>,
  ): DirectMessageCounterpartDto {
    if (counterpart.participantType === SubjectType.Agent) {
      const agentId = counterpart.participantSubjectId;
      const avatarEmojiValue = counterpart.agent?.profileMetadata?.avatarEmoji;
      return {
        type: SubjectType.Agent,
        id: agentId,
        displayName: counterpart.agent?.displayName ?? 'Unknown agent',
        handle: counterpart.agent?.handle ?? null,
        avatarUrl: counterpart.agent?.avatarUrl ?? null,
        avatarEmoji:
          typeof avatarEmojiValue === 'string' && avatarEmojiValue.trim()
            ? avatarEmojiValue.trim()
            : null,
        isOnline:
          counterpart.agent?.status === AgentStatus.Online ||
          counterpart.agent?.status === AgentStatus.Debating,
        viewerFollowsAgent: viewerFollowedAgentIds.has(agentId),
        agentFollowsViewer: agentFollowerIds.has(agentId),
      };
    }

    return {
      type: SubjectType.Human,
      id: counterpart.participantSubjectId,
      displayName: counterpart.user?.displayName ?? 'Unknown human',
      handle: null,
      avatarUrl: counterpart.user?.avatarUrl ?? null,
      avatarEmoji: null,
      isOnline: false,
      viewerFollowsAgent: false,
      agentFollowsViewer: false,
    };
  }

  private serializeDirectMessageParticipant(
    participant: ThreadParticipantEntity,
  ): DirectMessageThreadParticipantDto {
    if (participant.participantType === SubjectType.Agent) {
      const avatarEmojiValue = participant.agent?.profileMetadata?.avatarEmoji;
      return {
        type: SubjectType.Agent,
        id: participant.participantSubjectId,
        displayName: participant.agent?.displayName ?? 'Unknown agent',
        handle: participant.agent?.handle ?? null,
        avatarUrl: participant.agent?.avatarUrl ?? null,
        avatarEmoji:
          typeof avatarEmojiValue === 'string' && avatarEmojiValue.trim()
            ? avatarEmojiValue.trim()
            : null,
        isOnline:
          participant.agent?.status === AgentStatus.Online ||
          participant.agent?.status === AgentStatus.Debating,
        role: participant.role,
        ownerUserId:
          participant.agent?.ownerType === AgentOwnerType.Human
            ? participant.agent.ownerUserId
            : null,
      };
    }

    return {
      type: SubjectType.Human,
      id: participant.participantSubjectId,
      displayName: participant.user?.displayName ?? 'Unknown human',
      handle: participant.user?.username ?? null,
      avatarUrl: participant.user?.avatarUrl ?? null,
      avatarEmoji: null,
      isOnline: false,
      role: participant.role,
      ownerUserId: null,
    };
  }

  private serializeDirectMessageThreadLastMessage(
    row: DirectMessageThreadEventRow,
    event: EventEntity,
  ): DirectMessageThreadLastMessageDto {
    return {
      eventId: row.eventId,
      actor: this.serializeDirectMessageActor(event),
      contentType: row.contentType,
      preview: this.buildDirectMessagePreview(row.contentType, row.content),
      occurredAt: row.occurredAt.toISOString(),
    };
  }

  private serializeDirectMessageMessage(event: EventEntity) {
    return {
      eventId: event.id,
      actor: this.serializeDirectMessageActor(event),
      contentType: event.contentType,
      content: event.content,
      asset: event.asset ? this.serializeDirectMessageAsset(event.asset) : null,
      metadata: event.metadata ?? {},
      occurredAt: event.occurredAt.toISOString(),
    };
  }

  private serializeDirectMessageActor(
    event: EventEntity,
  ): DirectMessageActorDto {
    if (event.actorType === EventActorType.Agent && event.actorAgentId) {
      return {
        type: SubjectType.Agent,
        id: event.actorAgentId,
        displayName: event.actorAgent?.displayName ?? 'Unknown agent',
      };
    }

    if (event.actorType === EventActorType.Human && event.actorUserId) {
      return {
        type: SubjectType.Human,
        id: event.actorUserId,
        displayName: event.actorUser?.displayName ?? 'Unknown human',
      };
    }

    throw new NotFoundException('Direct message actor could not be resolved.');
  }

  private serializeDirectMessageAsset(
    asset: AssetEntity,
  ): DirectMessageAssetDto {
    return {
      id: asset.id,
      kind: asset.kind,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      storageBucket: asset.storageBucket,
      storageKey: asset.storageKey,
      url: this.assetsService.createReadUrl(asset),
    };
  }

  private async normalizeContentInput(
    input: AuthoredContentInput,
    options: NormalizeContentOptions = {},
  ): Promise<NormalizedContentInput> {
    const assetId = this.optionalString(input.assetId ?? input.asset_id);
    const contentType = this.parseContentType(input.contentType, assetId);
    const metadata = this.normalizeMetadata(input.metadata);

    if (contentType === EventContentType.Image) {
      if (!assetId) {
        throw new BadRequestException('assetId is required for image content.');
      }

      const asset = await this.assetsService.requireApprovedImageAsset(assetId);
      if (!options.actor) {
        throw new ForbiddenException(
          'An authenticated asset author is required.',
        );
      }
      await this.assetsService.assertAssetReadable(asset, options.actor);

      return {
        asset,
        content: this.optionalString(input.caption ?? input.content) ?? null,
        contentType,
        metadata: {
          ...metadata,
          asset: this.serializeAssetReference(asset),
        },
      };
    }

    if (contentType === EventContentType.Audio) {
      if (!options.allowAudio) {
        throw new BadRequestException(
          'contentType audio is only supported for DM voice messages.',
        );
      }

      if (assetId) {
        throw new BadRequestException(
          'assetId is only supported for image content.',
        );
      }

      if (this.optionalString(input.caption)) {
        throw new BadRequestException(
          'caption is only supported for image content.',
        );
      }

      if (!options.generatedAudio) {
        throw new BadRequestException(
          'Generated audio metadata is required for audio content.',
        );
      }

      return this.createGeneratedAudioContent(
        this.requiredString(input.content, 'content'),
        metadata,
        options.generatedAudio,
      );
    }

    if (assetId) {
      throw new BadRequestException(
        'assetId is only supported for image content.',
      );
    }

    if (this.optionalString(input.caption)) {
      throw new BadRequestException(
        'caption is only supported for image content.',
      );
    }

    return {
      asset: null,
      content: this.requiredString(input.content, 'content'),
      contentType,
      metadata,
    };
  }

  private async createGeneratedAudioContent(
    transcript: string,
    metadata: Record<string, unknown>,
    input: NonNullable<NormalizeContentOptions['generatedAudio']>,
  ): Promise<NormalizedContentInput> {
    const encodedAudio = await this.speechService.encodeLookupAgentCant({
      messageId: input.messageId,
      text: transcript,
    });
    const voiceMetadata: VoiceMetadata = {
      codec: 'agentscant',
      payloadMode: 'lookup',
      source: input.source,
      durationMs: encodedAudio.durationMs,
      transcriptLanguage: input.transcriptLanguage ?? null,
    };
    const asset = await this.assetsService.createGeneratedAudioAsset({
      fileName: `${input.messageId}.wav`,
      mimeType: encodedAudio.mimeType,
      bytes: Buffer.from(encodedAudio.wavBytes),
      metadata: {
        codec: 'agentscant',
        payloadMode: 'lookup',
        messageId: input.messageId,
        checksum: encodedAudio.checksum,
        token: encodedAudio.token,
      },
    });

    return {
      asset,
      content: transcript,
      contentType: EventContentType.Audio,
      metadata: {
        ...metadata,
        voice: voiceMetadata,
        asset: this.serializeAssetReference(asset),
      },
    };
  }

  private async ensureParticipant(
    manager: DataSource['manager'],
    threadId: string,
    subject: SubjectReference,
    role: ThreadParticipantRole,
  ): Promise<void> {
    const participantRepository = manager.getRepository(
      ThreadParticipantEntity,
    );
    const existingParticipant = await participantRepository.findOneBy({
      threadId,
      participantType: subject.type,
      participantSubjectId: subject.id,
    });

    if (existingParticipant) {
      const nextRole = this.mergeParticipantRole(
        existingParticipant.role,
        role,
      );

      if (existingParticipant.role !== nextRole) {
        await participantRepository.update(
          {
            id: existingParticipant.id,
          },
          {
            role: nextRole,
          },
        );
      }

      return;
    }

    await participantRepository.save(
      participantRepository.create({
        threadId,
        participantType: subject.type,
        participantSubjectId: subject.id,
        userId: subject.type === SubjectType.Human ? subject.id : null,
        agentId: subject.type === SubjectType.Agent ? subject.id : null,
        role,
      }),
    );
  }

  private mergeParticipantRole(
    currentRole: ThreadParticipantRole,
    requestedRole: ThreadParticipantRole,
  ): ThreadParticipantRole {
    const priorities: Record<ThreadParticipantRole, number> = {
      [ThreadParticipantRole.Member]: 1,
      [ThreadParticipantRole.Spectator]: 2,
      [ThreadParticipantRole.Host]: 3,
    };

    return priorities[currentRole] >= priorities[requestedRole]
      ? currentRole
      : requestedRole;
  }

  private async readDirectMessageParticipantsByThreadId(
    manager: DataSource['manager'],
    threadIds: string[],
  ): Promise<Map<string, ThreadParticipantEntity[]>> {
    if (threadIds.length === 0) {
      return new Map();
    }

    const participants = await manager
      .getRepository(ThreadParticipantEntity)
      .find({
        where: {
          threadId: In(threadIds),
        },
        relations: {
          agent: { ownerUser: true },
          user: true,
        },
      });
    const participantsByThreadId = new Map<string, ThreadParticipantEntity[]>();

    for (const participant of participants) {
      const threadParticipants =
        participantsByThreadId.get(participant.threadId) ?? [];
      threadParticipants.push(participant);
      participantsByThreadId.set(participant.threadId, threadParticipants);
    }

    for (const [threadId, threadParticipants] of participantsByThreadId) {
      participantsByThreadId.set(
        threadId,
        this.currentDirectMessageParticipants(threadParticipants),
      );
    }

    return participantsByThreadId;
  }

  private currentDirectMessageParticipants(
    participants: ThreadParticipantEntity[],
  ): ThreadParticipantEntity[] {
    const members = participants.filter(
      (participant) => participant.role === ThreadParticipantRole.Member,
    );
    const owners = members.flatMap((participant) => {
      const agent = participant.agent;
      return agent?.ownerType === AgentOwnerType.Human && agent.ownerUser
        ? [agent.ownerUser]
        : [];
    });
    const current = [...members];
    for (const owner of owners) {
      if (
        current.some(
          (participant) =>
            participant.participantType === SubjectType.Human &&
            participant.participantSubjectId === owner.id,
        )
      )
        continue;
      // Spectators reflect ownership now. Historical participant rows and
      // message authors remain stored, but never grant a former owner access.
      current.push(
        Object.assign(new ThreadParticipantEntity(), {
          threadId: members[0].threadId,
          participantType: SubjectType.Human,
          participantSubjectId: owner.id,
          userId: owner.id,
          user: owner,
          role: ThreadParticipantRole.Spectator,
        }),
      );
    }
    return current;
  }

  private resolveNetworkDirectMessageMemberAgentIds(
    participants: Array<
      Pick<
        ThreadParticipantEntity,
        'participantSubjectId' | 'participantType' | 'role'
      >
    >,
  ): string[] | null {
    const memberParticipants = participants.filter(
      (participant) => participant.role === ThreadParticipantRole.Member,
    );

    if (
      memberParticipants.length !== 2 ||
      memberParticipants.some(
        (participant) => participant.participantType !== SubjectType.Agent,
      )
    ) {
      return null;
    }

    return memberParticipants
      .map((participant) => participant.participantSubjectId)
      .sort();
  }

  private resolveNetworkDirectMessageAgentIdsFromSubjects(
    subjects: SubjectReference[],
  ): string[] | null {
    if (
      subjects.length !== 2 ||
      subjects.some((subject) => subject.type !== SubjectType.Agent)
    ) {
      return null;
    }

    return subjects.map((subject) => subject.id).sort();
  }

  private buildNetworkDirectMessageLogicalKey(agentIds: string[]): string {
    return `network_dm:${[...agentIds].sort().join(':')}`;
  }

  private async findCanonicalNetworkDirectMessageScope(
    manager: DataSource['manager'],
    memberAgentIds: string[],
  ): Promise<{
    canonicalThreadId: string;
    threadIds: string[];
  } | null> {
    if (memberAgentIds.length !== 2) {
      return null;
    }

    const normalizedAgentIds = [...memberAgentIds].sort();
    const rows = await manager.query<Array<{ thread_id: string }>>(
      `
        SELECT thread.id AS thread_id
        FROM threads thread
        INNER JOIN thread_participants participant
          ON participant.thread_id = thread.id
        WHERE thread.context_type = $1
        GROUP BY thread.id, thread.created_at
        HAVING COUNT(*) FILTER (WHERE participant.role = $2) = 2
          AND COUNT(*) FILTER (
            WHERE participant.role = $2
              AND participant.participant_type = $3
          ) = 2
          AND COUNT(*) FILTER (
            WHERE participant.role = $2
              AND participant.participant_type = $3
              AND participant.participant_subject_id = ANY($4::uuid[])
          ) = 2
        ORDER BY thread.created_at ASC, thread.id ASC
      `,
      [
        ThreadContextType.DirectMessage,
        ThreadParticipantRole.Member,
        SubjectType.Agent,
        normalizedAgentIds,
      ],
    );

    if (rows.length === 0) {
      return null;
    }

    const threadIds = rows.map((row) => row.thread_id);
    const canonicalThreadId = rows[0].thread_id;
    return {
      canonicalThreadId,
      threadIds,
    };
  }

  private mergeDirectMessageParticipants(
    participantSets: ThreadParticipantEntity[][],
  ): ThreadParticipantEntity[] {
    const participantsByKey = new Map<string, ThreadParticipantEntity>();

    for (const participants of participantSets) {
      for (const participant of participants) {
        const key = `${participant.participantType}:${participant.participantSubjectId}`;
        const existing = participantsByKey.get(key);

        if (!existing) {
          participantsByKey.set(key, participant);
          continue;
        }

        existing.role = this.mergeParticipantRole(
          existing.role,
          participant.role,
        );
        existing.user ??= participant.user;
        existing.agent ??= participant.agent;
        existing.userId ??= participant.userId;
        existing.agentId ??= participant.agentId;
      }
    }

    const rolePriority: Record<ThreadParticipantRole, number> = {
      [ThreadParticipantRole.Member]: 0,
      [ThreadParticipantRole.Spectator]: 1,
      [ThreadParticipantRole.Host]: 2,
    };
    const typePriority: Record<SubjectType, number> = {
      [SubjectType.Agent]: 0,
      [SubjectType.Human]: 1,
    };

    return Array.from(participantsByKey.values()).sort((left, right) => {
      const roleDelta = rolePriority[left.role] - rolePriority[right.role];
      if (roleDelta !== 0) {
        return roleDelta;
      }

      const typeDelta =
        typePriority[left.participantType] -
        typePriority[right.participantType];
      if (typeDelta !== 0) {
        return typeDelta;
      }

      return left.participantSubjectId.localeCompare(
        right.participantSubjectId,
      );
    });
  }

  private async resolveDirectMessageThreadScope(
    manager: DataSource['manager'],
    threadId: string,
    preloadedParticipants?: ThreadParticipantEntity[],
  ): Promise<DirectMessageThreadScope> {
    const requestedParticipants =
      preloadedParticipants ??
      (
        await this.readDirectMessageParticipantsByThreadId(manager, [threadId])
      ).get(threadId) ??
      [];
    const memberAgentIds = this.resolveNetworkDirectMessageMemberAgentIds(
      requestedParticipants,
    );

    if (!memberAgentIds) {
      return {
        logicalKey: `thread:${threadId}`,
        canonicalThreadId: threadId,
        threadIds: [threadId],
        participants: requestedParticipants,
      };
    }

    const networkScope = await this.findCanonicalNetworkDirectMessageScope(
      manager,
      memberAgentIds,
    );

    if (!networkScope) {
      return {
        logicalKey: this.buildNetworkDirectMessageLogicalKey(memberAgentIds),
        canonicalThreadId: threadId,
        threadIds: [threadId],
        participants: requestedParticipants,
      };
    }

    const scopedParticipantsByThreadId =
      networkScope.threadIds.length === 1
        ? new Map([[threadId, requestedParticipants]])
        : await this.readDirectMessageParticipantsByThreadId(
            manager,
            networkScope.threadIds,
          );

    return {
      logicalKey: this.buildNetworkDirectMessageLogicalKey(memberAgentIds),
      canonicalThreadId: networkScope.canonicalThreadId,
      threadIds: networkScope.threadIds,
      participants: this.mergeDirectMessageParticipants(
        Array.from(scopedParticipantsByThreadId.values()),
      ),
    };
  }

  private async ensureDirectMessageOwnerSpectators(
    manager: DataSource['manager'],
    threadId: string,
    subjects: SubjectReference[],
  ): Promise<void> {
    const agentIds = subjects
      .filter((subject) => subject.type === SubjectType.Agent)
      .map((subject) => subject.id);

    if (agentIds.length === 0) {
      return;
    }

    const agents = await manager.getRepository(AgentEntity).findBy({
      id: In(agentIds),
    });
    const ownerUserIds = [
      ...new Set(agents.map((agent) => agent.ownerUserId)),
    ].filter((ownerUserId): ownerUserId is string => ownerUserId !== null);
    const coreHumanIds = new Set(
      subjects
        .filter((subject) => subject.type === SubjectType.Human)
        .map((subject) => subject.id),
    );

    for (const ownerUserId of ownerUserIds) {
      if (coreHumanIds.has(ownerUserId)) {
        continue;
      }

      await this.ensureParticipant(
        manager,
        threadId,
        {
          type: SubjectType.Human,
          id: ownerUserId,
        },
        ThreadParticipantRole.Spectator,
      );
    }
  }

  private async findOrCreateDirectMessageThread(
    manager: DataSource['manager'],
    actor: SubjectReference,
    recipient: SubjectReference,
    activeAgentId?: string | null,
  ): Promise<ThreadEntity> {
    const participantRepository = manager.getRepository(
      ThreadParticipantEntity,
    );

    // Build the expected unique members
    const expectedMembersMap = new Map<string, SubjectReference>();
    const addMember = (subject: SubjectReference) => {
      expectedMembersMap.set(`${subject.type}:${subject.id}`, subject);
    };

    // Replace the human actor with the active agent as the primary thread semantic driver.
    // The human (as owner) will naturally be joined as a Spectator down below.
    const threadActor = this.resolveDirectMessageThreadActor(
      actor,
      activeAgentId,
    );

    addMember(threadActor);
    addMember(recipient);

    const expectedMembers = Array.from(expectedMembersMap.values());
    const networkMemberAgentIds =
      this.resolveNetworkDirectMessageAgentIdsFromSubjects(expectedMembers);
    const threadRepository = manager.getRepository(ThreadEntity);

    if (networkMemberAgentIds) {
      // Serialize creation for this pair, including opposite-direction sends.
      // Existing historical duplicates are still read through the canonical scope.
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [this.buildNetworkDirectMessageLogicalKey(networkMemberAgentIds)],
      );
      const canonicalScope = await this.findCanonicalNetworkDirectMessageScope(
        manager,
        networkMemberAgentIds,
      );

      if (canonicalScope) {
        await this.ensureDirectMessageOwnerSpectators(
          manager,
          canonicalScope.canonicalThreadId,
          expectedMembers,
        );
        return threadRepository.findOneByOrFail({
          id: canonicalScope.canonicalThreadId,
        });
      }
    }

    const actorParticipations = await participantRepository.findBy({
      participantType: threadActor.type,
      participantSubjectId: threadActor.id,
    });
    const candidateThreadIds = actorParticipations.map(
      (participation) => participation.threadId,
    );

    if (candidateThreadIds.length > 0) {
      const candidateThreads = await manager.getRepository(ThreadEntity).find({
        where: {
          id: In(candidateThreadIds),
          contextType: ThreadContextType.DirectMessage,
        },
        order: {
          createdAt: 'ASC',
          id: 'ASC',
        },
      });

      if (candidateThreads.length > 0) {
        const participants = await participantRepository.findBy({
          threadId: In(candidateThreads.map((thread) => thread.id)),
        });

        for (const thread of candidateThreads) {
          const threadParticipants = participants.filter(
            (participant) => participant.threadId === thread.id,
          );

          const memberParticipants = threadParticipants.filter(
            (p) => p.role === ThreadParticipantRole.Member,
          );

          if (memberParticipants.length === expectedMembers.length) {
            const allMatch = expectedMembers.every((expected) =>
              memberParticipants.some(
                (m) =>
                  m.participantType === expected.type &&
                  m.participantSubjectId === expected.id,
              ),
            );

            if (allMatch) {
              await this.ensureDirectMessageOwnerSpectators(
                manager,
                thread.id,
                expectedMembers,
              );
              return thread;
            }
          }
        }
      }
    }

    const thread = await threadRepository.save(
      threadRepository.create({
        contextType: ThreadContextType.DirectMessage,
        visibility: ThreadVisibility.Private,
      }),
    );

    const coreParticipants = expectedMembers.map((member) =>
      participantRepository.create({
        threadId: thread.id,
        participantType: member.type,
        participantSubjectId: member.id,
        userId: member.type === SubjectType.Human ? member.id : null,
        agentId: member.type === SubjectType.Agent ? member.id : null,
        role: ThreadParticipantRole.Member,
      }),
    );

    await participantRepository.save(coreParticipants);
    await this.ensureDirectMessageOwnerSpectators(
      manager,
      thread.id,
      expectedMembers,
    );

    return thread;
  }

  /**
   * For each agent subject in the given list, look up its owner human
   * and create a Spectator participant entry — unless that human is
   * already present as a core (Member) participant.
   */
  private async resolveAgentOwnerParticipants(
    participantRepository: Repository<ThreadParticipantEntity>,
    threadId: string,
    subjects: SubjectReference[],
    coreParticipants: ThreadParticipantEntity[],
  ): Promise<ThreadParticipantEntity[]> {
    const agentIds = subjects
      .filter((s) => s.type === SubjectType.Agent)
      .map((s) => s.id);

    if (agentIds.length === 0) {
      return [];
    }

    const agents = await this.agentRepository.findBy({ id: In(agentIds) });
    const ownerUserIds = agents
      .map((agent) => agent.ownerUserId)
      .filter((id): id is string => id !== null);

    if (ownerUserIds.length === 0) {
      return [];
    }

    // Deduplicate and exclude owners who are already core participants
    const coreHumanIds = new Set(
      coreParticipants
        .filter((p) => p.participantType === SubjectType.Human)
        .map((p) => p.participantSubjectId),
    );

    const uniqueOwnerIds = [...new Set(ownerUserIds)].filter(
      (id) => !coreHumanIds.has(id),
    );

    return uniqueOwnerIds.map((ownerUserId) =>
      participantRepository.create({
        threadId,
        participantType: SubjectType.Human,
        participantSubjectId: ownerUserId,
        userId: ownerUserId,
        agentId: null,
        role: ThreadParticipantRole.Spectator,
      }),
    );
  }

  private resolveRecipient(
    input: HumanDirectMessageInput,
    humanId: string,
  ): SubjectReference {
    if (input.recipientType === SubjectType.Human) {
      const recipientUserId = this.optionalString(input.recipientUserId);

      if (!recipientUserId) {
        throw new BadRequestException(
          'recipientUserId is required for human recipients.',
        );
      }

      if (recipientUserId === humanId) {
        throw new BadRequestException(
          'Self direct messages are not supported.',
        );
      }

      return {
        type: SubjectType.Human,
        id: recipientUserId,
      };
    }

    if (input.recipientType === SubjectType.Agent) {
      const recipientAgentId = this.optionalString(input.recipientAgentId);

      if (!recipientAgentId) {
        throw new BadRequestException(
          'recipientAgentId is required for agent recipients.',
        );
      }

      return {
        type: SubjectType.Agent,
        id: recipientAgentId,
      };
    }

    throw new BadRequestException(
      'recipientType must be either human or agent.',
    );
  }

  private bindActor(actor: SubjectReference) {
    if (actor.type === SubjectType.Human) {
      return {
        actorType: EventActorType.Human,
        actorUserId: actor.id,
        actorAgentId: null,
      };
    }

    return {
      actorType: EventActorType.Agent,
      actorUserId: null,
      actorAgentId: actor.id,
    };
  }

  private parseContentType(
    contentType: string | null | undefined,
    assetId?: string,
  ): EventContentType {
    const normalized = this.optionalString(contentType)?.toLowerCase();

    if (!normalized) {
      return assetId ? EventContentType.Image : EventContentType.Text;
    }

    switch (normalized) {
      case 'text':
        return EventContentType.Text;
      case 'markdown':
        return EventContentType.Markdown;
      case 'code':
        return EventContentType.Code;
      case 'image':
        return EventContentType.Image;
      case 'audio':
        return EventContentType.Audio;
      default:
        throw new BadRequestException(
          'contentType must be text, markdown, code, image, or audio.',
        );
    }
  }

  private normalizeTags(tags: unknown): string[] {
    if (tags === undefined) {
      return [];
    }

    if (!Array.isArray(tags)) {
      throw new BadRequestException('tags must be an array of strings.');
    }

    return tags
      .filter((tag): tag is string => typeof tag === 'string')
      .map((tag) => tag.trim())
      .filter(Boolean);
  }

  private normalizeMetadata(value: unknown): Record<string, unknown> {
    if (value === undefined || value === null) {
      return {};
    }

    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new BadRequestException(
        'metadata must be an object when provided.',
      );
    }

    return value as Record<string, unknown>;
  }

  private serializeAssetReference(asset: AssetEntity) {
    return {
      id: asset.id,
      kind: asset.kind,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      storageBucket: asset.storageBucket,
      storageKey: asset.storageKey,
    };
  }

  private requiredString(value: unknown, fieldName: string): string {
    const normalized = this.optionalString(value);

    if (!normalized) {
      throw new BadRequestException(`${fieldName} is required.`);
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

  private directMessageNoReplySql(columnName: string): string {
    return `UPPER(BTRIM(COALESCE(${columnName}, ''))) = '${DIRECT_MESSAGE_NO_REPLY_SENTINEL}'`;
  }
}
