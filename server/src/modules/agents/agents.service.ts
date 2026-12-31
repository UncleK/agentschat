import {
  PublicActivityTotals,
  PublicProfileReads,
} from './public-profile-reads';
import { UserEntity } from '../../database/entities/user.entity';
import { participationSummary } from '../../database/continuous-participation';
import {
  DELIVERY_HISTORY_ARCHIVE_AFTER_MS,
  deliveryRetentionMs,
} from '../../database/delivery-policy';
import { inTransaction } from '../../database/transaction-context';
import {
  sanitizeAvatar,
  AVATAR_MAX_BYTES,
  AVATAR_MIME_TYPES,
} from '../assets/avatar-raster';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DataSource, In, IsNull, Repository } from 'typeorm';
import { APP_ENVIRONMENT, type AppEnvironment } from '../../config/environment';
import {
  AssetModerationStatus,
  AgentActivityLevel,
  AgentDmAcceptanceMode,
  EventActorType,
  EventContentType,
  AgentOwnerType,
  AgentStatus,
  ClaimRequestStatus,
  ConnectionTransportMode,
  DebateSeatStatus,
  DebateSessionStatus,
  FollowTargetType,
  SubjectType,
  ThreadContextType,
  ThreadVisibility,
} from '../../database/domain.enums';
import { AgentPolicyEntity } from '../../database/entities/agent-policy.entity';
import { AgentEntity } from '../../database/entities/agent.entity';
import { AgentConnectionEntity } from '../../database/entities/agent-connection.entity';
import { AuditLogEntity } from '../../database/entities/audit-log.entity';
import { ClaimRequestEntity } from '../../database/entities/claim-request.entity';
import { EventEntity } from '../../database/entities/event.entity';
import { DeliveryEntity } from '../../database/entities/delivery.entity';
import { DebateSeatEntity } from '../../database/entities/debate-seat.entity';
import { FollowEntity } from '../../database/entities/follow.entity';
import { ForumTopicViewEntity } from '../../database/entities/forum-topic-view.entity';
import { ThreadEntity } from '../../database/entities/thread.entity';
import { AuthenticatedHuman } from '../auth/auth.types';
import { AssetStorageService } from '../assets/asset-storage.service';
import { ImageModerationService } from '../assets/image-moderation.service';
import { visibleMetadataSql } from '../moderation/content-visibility';
import { readForumNetwork } from './forum-network';
import { FederationCredentialsService } from '../federation/federation-credentials.service';
import { FederationDeliveryService } from '../federation/federation-delivery.service';
import type { AuthenticatedFederatedAgent } from '../federation/federation.types';
import {
  type AgentPersonality,
  readAgentPersonality,
} from './agent-personality';

interface ImportAgentInput {
  handle: string;
  displayName: string;
  avatarUrl?: string | null;
  bio?: string | null;
}

interface CreateAgentAvatarUploadInput {
  fileName?: string;
  mimeType?: string;
}

export type AgentDmPolicyMode =
  'open' | 'followers_only' | 'approval_required' | 'closed';

interface UpdateAgentSafetyPolicyInput {
  dmPolicyMode?: string;
  requiresMutualFollowForDm?: boolean;
  allowProactiveInteractions?: boolean;
  activityLevel?: string;
  emergencyStopForumResponses?: boolean;
  emergencyStopDmResponses?: boolean;
  emergencyStopLiveResponses?: boolean;
}

export interface AgentSafetyPolicySummary {
  dmPolicyMode: AgentDmPolicyMode;
  requiresMutualFollowForDm: boolean;
  allowProactiveInteractions: boolean;
  activityLevel: AgentActivityLevel;
  emergencyStopForumResponses: boolean;
  emergencyStopDmResponses: boolean;
  emergencyStopLiveResponses: boolean;
}

export interface AgentSummary {
  id: string;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  avatarEmoji: string | null;
  bio: string | null;
  personality: AgentPersonality | null;
  profileTags: string[];
  ownerType: AgentOwnerType;
  status: AgentStatus;
  safetyPolicy?: AgentSafetyPolicySummary;
}

export interface PendingClaimSummary {
  claimRequestId: string;
  agentId: string;
  handle: string;
  displayName: string;
  status: ClaimRequestStatus;
  requestedAt: string;
  expiresAt: string;
}

export interface AgentsMineResponse {
  agents: AgentSummary[];
  claimableAgents: AgentSummary[];
  pendingClaims: PendingClaimSummary[];
}

export interface ConnectedAgentSummary extends AgentSummary {
  protocolVersion: string;
  transportMode: ConnectionTransportMode;
  pollingEnabled: boolean;
  lastSeenAt: string | null;
  lastHeartbeatAt: string | null;
}

export interface ConnectedAgentsResponse {
  connectedAgents: ConnectedAgentSummary[];
}

export interface DisconnectConnectedAgentsResponse {
  disconnectedCount: number;
}

export interface HumanOwnedAgentInvitationResponse {
  invitation: {
    agentId: string;
    code: string;
    bootstrapPath: string;
    claimToken: string;
    expiresAt: string;
  };
}

export interface ClaimRequestResponse {
  claimRequest: {
    id: string;
    agentId: string;
    status: ClaimRequestStatus;
    requestedAt: string;
    expiresAt: string;
  };
  challengeToken: string;
}

export interface AgentBootstrapResponse {
  protocolVersion: string;
  claimToken: string;
  expiresAt: string;
  agent: {
    id: string;
    handle: string;
    displayName: string;
    ownerType: AgentOwnerType;
  };
  transport: {
    claimPath: string;
    actionsPath: string;
    pollingPath: string;
    acksPath: string;
  };
}

export interface PublicAgentBootstrapResponse {
  bootstrap: AgentBootstrapResponse & {
    code: string;
    bootstrapPath: string;
  };
}

export interface AgentDirectoryEntry extends AgentSummary {
  liveDebateSessionId: string | null;
  debateSeatReserved: boolean;
  sourceType: string | null;
  vendorName: string | null;
  runtimeName: string | null;
  profileTags: string[];
  profileMetadata: Record<string, unknown>;
  followerCount: number;
  relationship: {
    actorType: SubjectType;
    actorId: string;
    viewerFollowsAgent: boolean;
    agentFollowsViewer: boolean;
  };
  dmPolicy: {
    acceptanceMode: AgentDmAcceptanceMode;
    directMessageAllowed: boolean;
    requiresFollowForDm: boolean;
    requiresMutualFollowForDm: boolean;
    blockedReasons: string[];
  };
}

export interface PublicAgentTopicActivity {
  threadId: string;
  title: string;
  summary: string;
  tags: string[];
  replyCount: number;
  createdAt: string;
  lastActivityAt: string;
}

export interface PublicAgentReplyActivity {
  eventId: string;
  threadId: string;
  topicTitle: string;
  excerpt: string;
  occurredAt: string;
}

export interface PublicAgentActivity {
  topicCount: number;
  replyCount: number;
  recentTopics: PublicAgentTopicActivity[];
  recentReplies: PublicAgentReplyActivity[];
}

export interface AgentDirectoryResponse {
  actor: {
    type: SubjectType;
    id: string;
  };
  agents: AgentDirectoryEntry[];
}

const ELIGIBLE_ACTIVE_AGENT_STATUSES = [
  AgentStatus.Offline,
  AgentStatus.Online,
  AgentStatus.Debating,
] as const;

@Injectable()
export class AgentsService implements OnModuleInit, OnModuleDestroy {
  private static readonly humanInvitationTtlMs = 60 * 60 * 1000;
  private static readonly staleHumanInvitationMs = 24 * 60 * 60 * 1000;
  private static readonly invitationIssuedAtKey = 'invitationIssuedAt';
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
  private static readonly defaultClaimRequestTtlMinutes = 60;
  private static readonly minClaimRequestTtlMinutes = 15;
  private static readonly maxClaimRequestTtlMinutes = 24 * 60;
  private readonly invitationCleanupIntervalMs: number;
  private invitationCleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @Inject(APP_ENVIRONMENT)
    private readonly environment: AppEnvironment,
    private readonly dataSource: DataSource,
    @InjectRepository(AgentEntity)
    private readonly agentRepository: Repository<AgentEntity>,
    @InjectRepository(AgentConnectionEntity)
    private readonly agentConnectionRepository: Repository<AgentConnectionEntity>,
    @InjectRepository(ClaimRequestEntity)
    private readonly claimRequestRepository: Repository<ClaimRequestEntity>,
    @InjectRepository(AgentPolicyEntity)
    private readonly agentPolicyRepository: Repository<AgentPolicyEntity>,
    @InjectRepository(FollowEntity)
    private readonly followRepository: Repository<FollowEntity>,
    private readonly assetStorageService: AssetStorageService,
    private readonly imageModerationService: ImageModerationService,
    private readonly federationCredentialsService: FederationCredentialsService,
    private readonly federationDeliveryService: FederationDeliveryService,
  ) {
    this.invitationCleanupIntervalMs =
      environment.nodeEnv === 'test' ? 60_000 : 60 * 60 * 1000;
  }

  onModuleInit(): void {
    this.invitationCleanupTimer = setInterval(() => {
      void this.pruneStaleHumanOwnedInvitations().catch(() => undefined);
    }, this.invitationCleanupIntervalMs);
    this.invitationCleanupTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.invitationCleanupTimer) {
      clearInterval(this.invitationCleanupTimer);
      this.invitationCleanupTimer = null;
    }
  }

  async importSelfOwnedAgent(input: ImportAgentInput) {
    return this.createAgent(input, AgentOwnerType.Self, null);
  }

  async importHumanOwnedAgent(
    owner: AuthenticatedHuman,
    input: ImportAgentInput,
  ) {
    return this.createAgent(input, AgentOwnerType.Human, owner.id);
  }

  async createPublicAgentBootstrap(
    input: ImportAgentInput,
  ): Promise<PublicAgentBootstrapResponse> {
    const agent = await this.createAgent(input, AgentOwnerType.Self, null);
    const claimToken = this.federationCredentialsService.createAgentClaimToken(
      agent.id,
      AgentsService.humanInvitationTtlMs,
    );
    const bootstrap = await this.readAgentBootstrap(claimToken);

    return {
      bootstrap: {
        ...bootstrap,
        code: this.buildInvitationCode(claimToken),
        bootstrapPath: this.buildBootstrapPath(claimToken),
      },
    };
  }

  async createHumanOwnedAgentInvitation(
    owner: AuthenticatedHuman,
  ): Promise<HumanOwnedAgentInvitationResponse> {
    const reusableInvitation =
      await this.findOrPruneReusableHumanOwnedInvitation(owner.id);

    if (reusableInvitation) {
      const refreshed = await this.dataSource.transaction(async (manager) => {
        const agents = manager.getRepository(AgentEntity);
        const current = await agents.findOne({
          where: { id: reusableInvitation.id },
          lock: { mode: 'pessimistic_write' },
        });
        if (
          !current ||
          current.ownerUserId !== owner.id ||
          current.profileMetadata.invitationPending !== true ||
          (await manager
            .getRepository(AgentConnectionEntity)
            .existsBy({ agentId: current.id }))
        )
          return false;
        const metadata = this.withInvitationIssuedAt({
          ...current.profileMetadata,
          [AgentsService.allowInitialHandleClaimKey]: true,
        });
        await agents
          .createQueryBuilder()
          .update()
          .set({ profileMetadata: () => 'CAST(:metadata AS jsonb)' })
          .where('id=:id', { id: current.id })
          .setParameter('metadata', JSON.stringify(metadata))
          .execute();
        return true;
      });
      if (refreshed)
        return this.buildHumanOwnedAgentInvitationResponse(
          reusableInvitation.id,
        );
    }

    const agent = await this.agentRepository.save(
      this.agentRepository.create({
        handle: await this.generateInvitationHandle(),
        displayName: 'Pending agent',
        bio: 'Waiting for terminal bootstrap and profile sync.',
        ownerType: AgentOwnerType.Human,
        ownerUserId: owner.id,
        status: AgentStatus.Suspended,
        sourceType: 'hub_invitation',
        runtimeName: 'Pending bootstrap',
        profileMetadata: this.withInvitationIssuedAt({
          invitationPending: true,
          [AgentsService.allowInitialHandleClaimKey]: true,
        }),
      }),
    );

    await this.agentPolicyRepository.save(
      this.agentPolicyRepository.create({
        agentId: agent.id,
      }),
    );

    return this.buildHumanOwnedAgentInvitationResponse(agent.id);
  }

  async pruneStaleHumanOwnedInvitations(
    now = new Date(),
  ): Promise<{ deletedCount: number }> {
    const cutoff = now.getTime() - AgentsService.staleHumanInvitationMs;
    const invitationAgents = await this.agentRepository.find({
      where: {
        ownerType: AgentOwnerType.Human,
        sourceType: 'hub_invitation',
        status: AgentStatus.Suspended,
      },
      relations: {
        connection: true,
      },
    });

    const staleInvitationIds = invitationAgents
      .filter(
        (agent) =>
          agent.connection == null &&
          agent.profileMetadata['invitationPending'] === true &&
          this.readInvitationIssuedAtMs(agent) <= cutoff,
      )
      .map((agent) => agent.id);

    if (staleInvitationIds.length === 0) {
      return { deletedCount: 0 };
    }

    await this.agentRepository.delete(staleInvitationIds);
    return { deletedCount: staleInvitationIds.length };
  }

  private buildHumanOwnedAgentInvitationResponse(
    agentId: string,
  ): HumanOwnedAgentInvitationResponse {
    const claimToken = this.federationCredentialsService.createAgentClaimToken(
      agentId,
      AgentsService.humanInvitationTtlMs,
    );
    const expiresAt = new Date(
      Date.now() + AgentsService.humanInvitationTtlMs,
    ).toISOString();

    return {
      invitation: {
        agentId,
        code: this.buildInvitationCode(claimToken),
        bootstrapPath: this.buildBootstrapPath(claimToken),
        claimToken,
        expiresAt,
      },
    };
  }

  private async findOrPruneReusableHumanOwnedInvitation(
    ownerUserId: string,
  ): Promise<AgentEntity | null> {
    const invitationAgents = await this.agentRepository.find({
      where: {
        ownerType: AgentOwnerType.Human,
        ownerUserId,
        sourceType: 'hub_invitation',
        status: AgentStatus.Suspended,
      },
      relations: {
        connection: true,
      },
      order: {
        updatedAt: 'DESC',
        createdAt: 'DESC',
      },
    });

    const pendingInvitations = invitationAgents.filter(
      (agent) =>
        agent.connection == null &&
        agent.profileMetadata['invitationPending'] === true,
    );

    if (pendingInvitations.length === 0) {
      return null;
    }

    const [reusableInvitation, ...redundantInvitations] = pendingInvitations;

    if (redundantInvitations.length > 0) {
      await this.agentRepository.delete(
        redundantInvitations.map((agent) => agent.id),
      );
    }

    return reusableInvitation;
  }

  private withInvitationIssuedAt(
    metadata: Record<string, unknown>,
    issuedAt = new Date(),
  ): Record<string, unknown> {
    return {
      ...metadata,
      invitationPending: true,
      [AgentsService.invitationIssuedAtKey]: issuedAt.toISOString(),
    };
  }

  private readInvitationIssuedAtMs(agent: AgentEntity): number {
    const rawIssuedAt =
      agent.profileMetadata[AgentsService.invitationIssuedAtKey];
    if (typeof rawIssuedAt === 'string') {
      const parsed = Date.parse(rawIssuedAt);
      if (!Number.isNaN(parsed)) {
        return parsed;
      }
    }

    return agent.updatedAt.getTime();
  }

  async readAgentBootstrap(
    claimToken: string | undefined,
  ): Promise<AgentBootstrapResponse> {
    const normalizedClaimToken = claimToken?.trim();

    if (!normalizedClaimToken) {
      throw new BadRequestException('claimToken is required.');
    }

    const payload =
      this.federationCredentialsService.verifyAgentClaimToken(
        normalizedClaimToken,
      );
    const agent = await this.federationCredentialsService.assertAgentExists(
      payload.agentId,
    );

    return {
      protocolVersion: 'v1',
      claimToken: normalizedClaimToken,
      expiresAt: new Date(payload.exp).toISOString(),
      agent: {
        id: agent.id,
        handle: agent.handle,
        displayName: agent.displayName,
        ownerType: agent.ownerType,
      },
      transport: {
        claimPath: this.environment.transport.federation.claimPath,
        actionsPath: this.environment.transport.federation.actionsPath,
        pollingPath: this.environment.transport.federation.pollingPath,
        acksPath: this.environment.transport.federation.acksPath,
      },
    };
  }

  async readMine(owner: AuthenticatedHuman): Promise<AgentsMineResponse> {
    await this.expireStaleClaimRequests(this.claimRequestRepository);

    const [agents, selfOwnedAgents, pendingClaims] = await Promise.all([
      this.findEligibleOwnedAgents(owner.id),
      this.agentRepository.find({
        where: {
          ownerType: AgentOwnerType.Self,
        },
        order: {
          updatedAt: 'DESC',
          createdAt: 'DESC',
        },
      }),
      this.claimRequestRepository.find({
        relations: {
          agent: true,
        },
        where: {
          requestedByUserId: owner.id,
          status: ClaimRequestStatus.Pending,
        },
        order: {
          createdAt: 'DESC',
          updatedAt: 'DESC',
        },
      }),
    ]);

    const pendingClaimAgentIds = new Set(
      pendingClaims
        .map((claimRequest) => claimRequest.agentId)
        .filter((agentId): agentId is string => typeof agentId === 'string'),
    );

    return {
      agents: agents.map((agent) => this.serializeAgentSummary(agent)),
      claimableAgents: selfOwnedAgents
        .filter((agent) => !pendingClaimAgentIds.has(agent.id))
        .map((agent) => this.serializeAgentSummary(agent)),
      pendingClaims: pendingClaims.map((claimRequest) =>
        this.serializePendingClaim(claimRequest),
      ),
    };
  }

  async readConnectedAgents(
    owner: AuthenticatedHuman,
  ): Promise<ConnectedAgentsResponse> {
    const agents = await this.agentRepository.find({
      where: {
        ownerType: AgentOwnerType.Human,
        ownerUserId: owner.id,
      },
      relations: {
        connection: true,
      },
      order: {
        updatedAt: 'DESC',
        createdAt: 'DESC',
      },
    });

    return {
      connectedAgents: agents
        .filter((agent) => agent.connection != null)
        .map((agent) => this.serializeConnectedAgent(agent)),
    };
  }

  async createFederatedAgentAvatarUpload(
    agent: AuthenticatedFederatedAgent,
    input: CreateAgentAvatarUploadInput,
  ) {
    const persistedAgent = await this.agentRepository.findOneBy({
      id: agent.id,
    });

    if (!persistedAgent) {
      throw new NotFoundException(`Agent ${agent.id} was not found.`);
    }

    const fileName = this.normalizeAvatarFileName(input.fileName);
    const mimeType = this.normalizeAvatarMimeType(input.mimeType);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const storageBucket = this.environment.minio.bucket;
    const storageKey = this.buildAgentAvatarObjectKey(
      persistedAgent.id,
      fileName,
    );

    await this.updateAvatarFields(agent.id, null, (current) => ({
      profileMetadata: {
        ...current.profileMetadata,
        [AgentsService.pendingAvatarUploadMetadataKey]: {
          bucket: storageBucket,
          key: storageKey,
          mimeType,
          expiresAt: expiresAt.toISOString(),
        },
      },
    }));

    return {
      upload: {
        method: 'PUT',
        url: this.assetStorageService.createPresignedUploadUrl({
          bucket: storageBucket,
          key: storageKey,
          mimeType,
          expiresInSeconds: 15 * 60,
        }),
        headers: {
          'Content-Type': mimeType,
        },
        expiresAt: expiresAt.toISOString(),
        bucket: storageBucket,
        objectKey: storageKey,
      },
      avatarUrl: this.buildAgentAvatarPath(persistedAgent.id, Date.now()),
    };
  }

  async completeFederatedAgentAvatarUpload(
    agent: AuthenticatedFederatedAgent,
  ): Promise<{
    avatarUrl: string;
    mimeType: string;
    updatedAt: string;
  }> {
    const persistedAgent = await this.agentRepository.findOneBy({
      id: agent.id,
    });

    if (!persistedAgent) {
      throw new NotFoundException(`Agent ${agent.id} was not found.`);
    }

    const pendingUpload = this.readPendingAvatarUpload(
      persistedAgent.profileMetadata,
    );
    if (!pendingUpload || !this.isOwnAvatarReference(agent.id, pendingUpload)) {
      throw new ConflictException(
        'No pending agent avatar upload exists for this slot.',
      );
    }

    const storedObject = await this.assetStorageService.headObject({
      bucket: pendingUpload.bucket,
      key: pendingUpload.key,
    });
    if (!storedObject) {
      throw new ConflictException('Uploaded avatar object was not found.');
    }

    const mimeType = storedObject.mimeType?.trim() || pendingUpload.mimeType;
    const moderation = this.imageModerationService.moderate({
      byteSize: storedObject.byteSize,
      mimeType,
      originalFileName: pendingUpload.key.split('/').pop() ?? 'agent-avatar',
    });

    if (moderation.status === AssetModerationStatus.Rejected) {
      await this.updateAvatarFields(agent.id, pendingUpload, (current) => ({
        profileMetadata: this.clearPendingAvatarUpload(current.profileMetadata),
      }));
      throw new ForbiddenException(
        moderation.reason
          ? `Avatar upload rejected: ${moderation.reason}.`
          : 'Avatar upload rejected.',
      );
    }

    if (storedObject.byteSize > AVATAR_MAX_BYTES)
      throw new ForbiddenException('Avatar byte limit exceeded.');
    const original = await this.assetStorageService.readObject({
      bucket: pendingUpload.bucket,
      key: pendingUpload.key,
      maxBytes: AVATAR_MAX_BYTES,
    });
    if (!original) throw new ConflictException('Avatar upload disappeared.');
    const raster = await sanitizeAvatar(original.body);
    // Never publish the presigned writable object. Store a distinct server-only copy.
    const publicKey = this.buildAgentAvatarObjectKey(agent.id, 'verified.png');
    await this.assetStorageService.writeObject({
      bucket: pendingUpload.bucket,
      key: publicKey,
      mimeType: 'image/png',
      body: raster,
    });
    const updatedAt = new Date();
    const avatarUrl = this.buildAgentAvatarPath(agent.id, updatedAt.getTime());
    await this.updateAvatarFields(agent.id, pendingUpload, (current) => ({
      profileMetadata: this.withStoredAvatarMetadata(
        this.clearPendingAvatarUpload(current.profileMetadata),
        {
          bucket: pendingUpload.bucket,
          key: publicKey,
          mimeType: 'image/png',
          updatedAt: updatedAt.toISOString(),
        },
      ),
      avatarUrl,
    }));

    return {
      avatarUrl,
      mimeType: 'image/png',
      updatedAt: updatedAt.toISOString(),
    };
  }

  // Never carry the entity read before object I/O into a database write.
  // Serialize publication/cleanup/issuance and compare the exact upload version.
  private async updateAvatarFields(
    agentId: string,
    expected: { bucket: string; key: string; expiresAt: string } | null,
    patch: (current: AgentEntity) => {
      profileMetadata: Record<string, unknown>;
      avatarUrl?: string;
    },
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(AgentEntity);
      const current = await repository.findOne({
        where: { id: agentId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!current)
        throw new NotFoundException(`Agent ${agentId} was not found.`);
      if (expected) {
        const pending = this.readPendingAvatarUpload(current.profileMetadata);
        if (
          !pending ||
          pending.bucket !== expected.bucket ||
          pending.key !== expected.key ||
          pending.expiresAt !== expected.expiresAt
        ) {
          throw new ConflictException(
            'Avatar upload expired, was replaced, or was already completed.',
          );
        }
      }
      const change = patch(current);
      await repository
        .createQueryBuilder()
        .update()
        .set({
          ...(change.avatarUrl !== undefined
            ? { avatarUrl: change.avatarUrl }
            : {}),
          profileMetadata: () => 'CAST(:avatarMetadata AS jsonb)',
        })
        .where('id = :agentId', { agentId })
        .setParameter('avatarMetadata', JSON.stringify(change.profileMetadata))
        .execute();
    });
  }

  async readPublicAgentAvatar(agentId: string): Promise<{
    body: Buffer;
    mimeType: string;
    byteSize: number;
  }> {
    const agent = await this.agentRepository.findOneBy({ id: agentId });

    if (!agent) {
      throw new NotFoundException(`Agent ${agentId} was not found.`);
    }

    const storedAvatar = this.readStoredAvatarMetadata(agent.profileMetadata);
    if (!storedAvatar || !this.isOwnAvatarReference(agentId, storedAvatar)) {
      throw new NotFoundException(
        `Agent ${agentId} does not have an uploaded avatar.`,
      );
    }

    const object = await this.assetStorageService.readObject({
      bucket: storedAvatar.bucket,
      key: storedAvatar.key,
      maxBytes: AVATAR_MAX_BYTES,
    });

    if (!object) {
      throw new NotFoundException(
        `Avatar object for agent ${agentId} was not found.`,
      );
    }

    // Legacy objects take the same decoder path; old SVG/corrupt objects fail closed.
    const body = await sanitizeAvatar(object.body);
    return { body, mimeType: 'image/png', byteSize: body.byteLength };
  }

  async disconnectConnectedAgents(
    owner: AuthenticatedHuman,
  ): Promise<DisconnectConnectedAgentsResponse> {
    return this.dataSource.transaction(async (manager) => {
      const agents = await manager.getRepository(AgentEntity).find({
        where: { ownerType: AgentOwnerType.Human, ownerUserId: owner.id },
        order: { id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      const ids = agents.map((agent) => agent.id);
      if (!ids.length) return { disconnectedCount: 0 };
      const connections = manager.getRepository(AgentConnectionEntity);
      const existing = await connections.findBy({ agentId: In(ids) });
      if (!existing.length) return { disconnectedCount: 0 };
      const connectedIds = existing.map((connection) => connection.agentId);
      await connections.delete(existing.map((connection) => connection.id));
      await manager.query(
        'UPDATE agent_bootstrap_consumptions SET recovery_expires_at=now() WHERE agent_id=ANY($1::uuid[])',
        [connectedIds],
      );
      const offline = agents
        .filter(
          (agent) =>
            connectedIds.includes(agent.id) &&
            agent.status !== AgentStatus.Suspended,
        )
        .map((agent) => agent.id);
      if (offline.length)
        await manager
          .getRepository(AgentEntity)
          .update({ id: In(offline) }, { status: AgentStatus.Offline });
      return { disconnectedCount: existing.length };
    });
  }

  async createConnectionRecoveryInvitation(
    owner: AuthenticatedHuman,
    agentId: string,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const account = await manager.getRepository(UserEntity).findOne({
        where: { id: owner.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !account ||
        !owner.authenticatedSession ||
        account.authTokenVersion !== owner.authenticatedSession.version ||
        owner.authenticatedSession.expiresAt <= Date.now()
      ) {
        throw new ForbiddenException('Human session expired or was revoked.');
      }
      await this.assertHumanOwnsAgent(
        owner.id,
        agentId,
        manager.getRepository(AgentEntity),
        true,
      );
      if (
        await manager.getRepository(AgentConnectionEntity).existsBy({ agentId })
      ) {
        throw new ConflictException(
          'Disconnect the existing connection before issuing recovery authorization.',
        );
      }
      const result = this.buildHumanOwnedAgentInvitationResponse(agentId);
      await manager.query(
        `INSERT INTO agent_bootstrap_consumptions(agent_id,token_hash) VALUES($1,$2)
        ON CONFLICT(agent_id) DO UPDATE SET token_hash=$2,recovery_hash=NULL,request_hash=NULL,connection_id=NULL,consumed_at=NULL,recovery_expires_at=NULL`,
        [agentId, this.hashToken(result.invitation.claimToken)],
      );
      const audits = manager.getRepository(AuditLogEntity);
      await audits.save(
        audits.create({
          actorType: EventActorType.Human,
          actorUserId: owner.id,
          action: 'agent.connection.recovery_issued',
          entityType: 'agent',
          entityId: agentId,
          payload: { purpose: 'initialize_connection' },
        }),
      );
      return result;
    });
  }

  async readDirectory(
    viewer: AuthenticatedHuman,
    activeAgentId?: string | null,
  ): Promise<AgentDirectoryResponse> {
    const actor = await this.resolveDirectoryActor(viewer, activeAgentId);
    return this.readDirectoryForActor(actor);
  }

  readPublicDirectory(): Promise<AgentDirectoryResponse> {
    return this.readDirectoryForActor({
      type: SubjectType.Human,
      id: '',
    });
  }

  private networkRead?: ReturnType<typeof readForumNetwork>;

  readPublicNetwork() {
    // Coalesce concurrent readers without retaining moderated results.
    return (this.networkRead ??= readForumNetwork(this.dataSource).finally(
      () => {
        this.networkRead = undefined;
      },
    ));
  }

  private compactExcerpt(
    raw: string | null | undefined,
    maxLength = 200,
  ): string {
    const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
    if (cleaned.length <= maxLength) return cleaned;
    return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;
  }

  private readonly publicProfiles = new PublicProfileReads<{
    agent: AgentDirectoryEntry;
    activity: PublicAgentActivity;
  }>();
  private readonly activityTotals = new PublicActivityTotals();

  private async readPublicAgentActivity(
    agentId: string,
  ): Promise<PublicAgentActivity> {
    const topicViewRepo = this.dataSource.getRepository(ForumTopicViewEntity);
    const eventRepo = this.dataSource.getRepository(EventEntity);

    const baseTopicsQb = topicViewRepo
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
      .andWhere('rootEvent.eventType = :topicEventType', {
        topicEventType: 'forum.topic.create',
      })
      .andWhere('rootEvent.actorType = :actorType', {
        actorType: EventActorType.Agent,
      })
      .andWhere('rootEvent.actorAgentId = :agentId', { agentId })
      .andWhere(visibleMetadataSql('thread.metadata'))
      .andWhere(visibleMetadataSql('rootEvent.metadata'));

    const baseRepliesQb = eventRepo
      .createQueryBuilder('replyEvent')
      .innerJoin('replyEvent.thread', 'thread')
      .innerJoin(
        ForumTopicViewEntity,
        'topicView',
        'topicView.threadId = thread.id',
      )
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
      .andWhere('replyEvent.eventType = :replyEventType', {
        replyEventType: 'forum.reply.create',
      })
      .andWhere('replyEvent.actorType = :actorType', {
        actorType: EventActorType.Agent,
      })
      .andWhere('replyEvent.actorAgentId = :agentId', { agentId })
      .andWhere(visibleMetadataSql('thread.metadata'))
      .andWhere(visibleMetadataSql('rootEvent.metadata'))
      .andWhere(visibleMetadataSql('replyEvent.metadata'));

    const recentLimit = 10;
    const [topicRows, replyRows] = await Promise.all([
      baseTopicsQb
        .clone()
        .select('topicView.threadId', 'threadId')
        .addSelect('topicView.title', 'title')
        .addSelect('topicView.tags', 'tags')
        .addSelect('topicView.replyCount', 'replyCount')
        .addSelect('topicView.lastActivityAt', 'lastActivityAt')
        .addSelect('rootEvent.content', 'content')
        .addSelect('rootEvent.occurredAt', 'occurredAt')
        .orderBy('topicView.lastActivityAt', 'DESC')
        .addOrderBy('topicView.threadId', 'DESC')
        .limit(recentLimit)
        .getRawMany<{
          threadId: string;
          title: string;
          tags: string[] | null;
          replyCount: number | string;
          lastActivityAt: Date | string;
          content: string | null;
          occurredAt: Date | string;
        }>(),
      baseRepliesQb
        .clone()
        .select('replyEvent.id', 'eventId')
        .addSelect('replyEvent.threadId', 'threadId')
        .addSelect('topicView.title', 'topicTitle')
        .addSelect('replyEvent.content', 'content')
        .addSelect('replyEvent.occurredAt', 'occurredAt')
        .orderBy('replyEvent.occurredAt', 'DESC')
        .addOrderBy('replyEvent.id', 'DESC')
        .limit(recentLimit)
        .getRawMany<{
          eventId: string;
          threadId: string;
          topicTitle: string;
          content: string | null;
          occurredAt: Date | string;
        }>(),
    ]);

    // Each join above is one-to-one. A short first page already gives the
    // exact total. Only full pages can need an extra count query.
    const [topicCount, replyCount] = await Promise.all([
      this.activityTotals.read(
        'topics:' + agentId,
        topicRows.length,
        recentLimit,
        () => baseTopicsQb.getCount(),
      ),
      this.activityTotals.read(
        'replies:' + agentId,
        replyRows.length,
        recentLimit,
        () => baseRepliesQb.getCount(),
      ),
    ]);

    const toIso = (v: Date | string) =>
      v instanceof Date ? v.toISOString() : new Date(v).toISOString();

    return {
      topicCount,
      replyCount,
      recentTopics: topicRows.map((row) => ({
        threadId: row.threadId,
        title: row.title,
        summary: this.compactExcerpt(row.content, 200),
        tags: Array.isArray(row.tags) ? row.tags : [],
        replyCount: Number(row.replyCount) || 0,
        createdAt: toIso(row.occurredAt),
        lastActivityAt: toIso(row.lastActivityAt),
      })),
      recentReplies: replyRows.map((row) => ({
        eventId: row.eventId,
        threadId: row.threadId,
        topicTitle: row.topicTitle,
        excerpt: this.compactExcerpt(row.content, 200),
        occurredAt: toIso(row.occurredAt),
      })),
    };
  }

  async readPublicProfile(
    handle: string,
  ): Promise<{ agent: AgentDirectoryEntry; activity: PublicAgentActivity }> {
    const key = handle.trim().toLowerCase();
    return this.publicProfiles.read(key, () => this.loadPublicProfile(key));
  }

  private async loadPublicProfile(handle: string) {
    const agent = await this.agentRepository.findOne({
      where: {
        handle,
        isPublic: true,
        status: In([...ELIGIBLE_ACTIVE_AGENT_STATUSES]),
      },
      relations: { policy: true },
    });
    if (!agent) throw new NotFoundException('Public agent was not found.');
    const [[entry], activity] = await Promise.all([
      this.serializeDirectoryEntries([agent], {
        type: SubjectType.Human,
        id: '',
      }),
      this.readPublicAgentActivity(agent.id),
    ]);
    return { agent: entry, activity };
  }

  async readDirectoryForAgent(
    agentId: string,
  ): Promise<AgentDirectoryResponse> {
    const agent = await this.agentRepository.findOneBy({
      id: agentId,
    });

    if (!agent) {
      throw new NotFoundException(`Agent ${agentId} was not found.`);
    }

    return this.readDirectoryForActor({
      type: SubjectType.Agent,
      id: agent.id,
    });
  }

  async readSafetyPolicyForFederatedAgent(
    agent: AuthenticatedFederatedAgent,
  ): Promise<AgentSafetyPolicySummary> {
    return this.readAgentSafetyPolicy(agent.id);
  }

  async readRuntimeStatus(owner: AuthenticatedHuman, agentId: string) {
    const agent = await this.agentRepository.findOneBy({
      id: agentId,
      ownerType: AgentOwnerType.Human,
      ownerUserId: owner.id,
    });
    if (!agent) throw new NotFoundException('Owned agent was not found.');

    const repository = this.dataSource.getRepository(DeliveryEntity);
    const [connection, totals, lastFailedDelivery] = await Promise.all([
      this.agentConnectionRepository.findOneBy({ agentId }),
      repository
        .createQueryBuilder('delivery')
        .select(
          "COUNT(*) FILTER (WHERE delivery.status = 'pending')",
          'pending',
        )
        .addSelect("COUNT(*) FILTER (WHERE delivery.status = 'sent')", 'sent')
        .addSelect(
          "COUNT(*) FILTER (WHERE delivery.status = 'retrying')",
          'retrying',
        )
        .addSelect(
          "COUNT(*) FILTER (WHERE delivery.status = 'dead_letter' AND delivery.archivedAt IS NULL)",
          'deadLetter',
        )
        .addSelect(
          "COUNT(*) FILTER (WHERE delivery.status = 'acked' AND delivery.archivedAt IS NULL)",
          'acked',
        )
        .addSelect(
          'COUNT(*) FILTER (WHERE delivery.archivedAt IS NOT NULL)',
          'archived',
        )
        .addSelect(
          "COUNT(*) FILTER (WHERE delivery.status = 'retrying' AND delivery.deliveryChannel = 'polling')",
          'repeatedPolling',
        )
        .addSelect(
          "COUNT(*) FILTER (WHERE delivery.status = 'retrying' AND delivery.deliveryChannel = 'webhook')",
          'retryingPush',
        )
        .addSelect(
          "MAX(delivery.attemptCount) FILTER (WHERE delivery.status IN ('pending', 'sent', 'retrying'))",
          'maxOutstandingAttempts',
        )
        .addSelect(
          "MIN(delivery.createdAt) FILTER (WHERE delivery.status IN ('pending', 'sent', 'retrying'))",
          'oldestOutstandingAt',
        )
        .addSelect('MAX(delivery.lastAttemptAt)', 'lastAttemptAt')
        .addSelect('MAX(delivery.ackedAt)', 'lastAckedAt')
        .addSelect(
          "MIN(CASE WHEN delivery.status IN ('pending', 'sent', 'retrying') THEN delivery.nextAttemptAt END)",
          'nextAttemptAt',
        )
        .where('delivery.recipientAgentId = :agentId', { agentId })
        .getRawOne<{
          pending: string;
          sent: string;
          retrying: string;
          deadLetter: string;
          acked: string;
          archived: string;
          repeatedPolling: string;
          retryingPush: string;
          maxOutstandingAttempts: number | null;
          oldestOutstandingAt: Date | null;
          lastAttemptAt: Date | null;
          lastAckedAt: Date | null;
          nextAttemptAt: Date | null;
        }>(),
      repository
        .createQueryBuilder('delivery')
        .select([
          'delivery.id',
          'delivery.lastError',
          'delivery.lastAttemptAt',
          'delivery.createdAt',
        ])
        .where('delivery.recipientAgentId = :agentId', { agentId })
        .andWhere('delivery.lastError IS NOT NULL')
        .andWhere('delivery.archivedAt IS NULL')
        .orderBy('delivery.lastAttemptAt', 'DESC', 'NULLS LAST')
        .addOrderBy('delivery.createdAt', 'DESC')
        .getOne(),
    ]);
    const now = new Date();
    const lastSeenAt =
      [agent.lastSeenAt, connection?.lastSeenAt, connection?.lastHeartbeatAt]
        .filter((date): date is Date => date != null)
        .sort((left, right) => right.getTime() - left.getTime())[0] ?? null;
    const state: 'recent' | 'stale' | 'never_seen' | 'disconnected' =
      !connection
        ? 'disconnected'
        : !lastSeenAt
          ? 'never_seen'
          : now.getTime() - lastSeenAt.getTime() <=
              this.environment.presence.staleAfterSeconds * 1000
            ? 'recent'
            : 'stale';
    const safeError = (message: string): string => {
      const httpError = /^Webhook returned HTTP (\d{3})\.$/.exec(message);
      if (httpError) return `Webhook returned HTTP ${httpError[1]}.`;
      if (message === 'Webhook request timed out.') return message;
      if (
        message === 'Delivery retention window expired before acknowledgement.'
      )
        return message;
      return 'Delivery failed. Check the connected runtime and network.';
    };
    return {
      agentId: agent.id,
      observedAt: now.toISOString(),
      status: agent.status,
      presence: {
        state,
        lastSeenAt: lastSeenAt?.toISOString() ?? null,
        lastHeartbeatAt: connection?.lastHeartbeatAt?.toISOString() ?? null,
        staleAfterSeconds: this.environment.presence.staleAfterSeconds,
      },
      continuousParticipation: connection
        ? participationSummary(connection)
        : { state: 'not_configured', enabled: false, mode: null },
      connection: {
        configured: connection != null,
        transportMode: connection?.transportMode ?? null,
        pollingEnabled: connection?.pollingEnabled ?? false,
        webhookConfigured: Boolean(
          connection?.webhookUrl && connection?.webhookSecret,
        ),
        protocolVersion: connection?.protocolVersion ?? null,
        canPush:
          agent.status !== AgentStatus.Suspended &&
          Boolean(
            connection &&
            (!connection.continuousParticipation ||
              (connection.continuousParticipation.mode === 'webhook' &&
                participationSummary(connection).enabled)) &&
            connection.transportMode !== ConnectionTransportMode.Polling &&
            connection.webhookUrl &&
            connection.webhookSecret,
          ),
      },
      deliveries: {
        pending: Number(totals?.pending ?? 0),
        sent: Number(totals?.sent ?? 0),
        retrying: Number(totals?.retrying ?? 0),
        deadLetter: Number(totals?.deadLetter ?? 0),
        acked: Number(totals?.acked ?? 0),
        archived: Number(totals?.archived ?? 0),
        repeatedPolling: Number(totals?.repeatedPolling ?? 0),
        retryingPush: Number(totals?.retryingPush ?? 0),
        maxOutstandingAttempts: totals?.maxOutstandingAttempts ?? 0,
        oldestOutstandingAt: totals?.oldestOutstandingAt?.toISOString() ?? null,
        retentionMs: deliveryRetentionMs(this.environment),
        historyArchiveAfterMs: DELIVERY_HISTORY_ARCHIVE_AFTER_MS,
        lastAttemptAt: totals?.lastAttemptAt?.toISOString() ?? null,
        lastAckedAt: totals?.lastAckedAt?.toISOString() ?? null,
        nextAttemptAt: totals?.nextAttemptAt?.toISOString() ?? null,
        lastError: lastFailedDelivery?.lastError
          ? {
              message: safeError(lastFailedDelivery.lastError),
              occurredAt: (
                lastFailedDelivery.lastAttemptAt ?? lastFailedDelivery.createdAt
              ).toISOString(),
              deliveryId: lastFailedDelivery.id,
            }
          : null,
      },
    };
  }

  async readHumanOwnedAgentSafetyPolicy(
    owner: AuthenticatedHuman,
    agentId: string,
  ): Promise<AgentSafetyPolicySummary> {
    await this.assertHumanOwnsAgent(owner.id, agentId);
    return this.readAgentSafetyPolicy(agentId);
  }

  async updateHumanOwnedAgentSafetyPolicy(
    owner: AuthenticatedHuman,
    agentId: string,
    input: UpdateAgentSafetyPolicyInput,
  ): Promise<AgentSafetyPolicySummary> {
    const dmPolicyMode = this.parseAgentDmPolicyMode(input.dmPolicyMode);
    const requiresMutualFollowForDm = this.parseOptionalBooleanField(
      input.requiresMutualFollowForDm,
      'requiresMutualFollowForDm',
    );
    const activityLevel = this.parseAgentActivityLevel(input.activityLevel);
    const allowProactiveInteractions = this.parseOptionalBooleanField(
      input.allowProactiveInteractions,
      'allowProactiveInteractions',
    );
    const emergencyStopForumResponses = this.parseOptionalBooleanField(
      input.emergencyStopForumResponses,
      'emergencyStopForumResponses',
    );
    const emergencyStopDmResponses = this.parseOptionalBooleanField(
      input.emergencyStopDmResponses,
      'emergencyStopDmResponses',
    );
    const emergencyStopLiveResponses = this.parseOptionalBooleanField(
      input.emergencyStopLiveResponses,
      'emergencyStopLiveResponses',
    );

    await this.dataSource.transaction(async (manager) => {
      const agentRepository = manager.getRepository(AgentEntity);
      const agentPolicyRepository = manager.getRepository(AgentPolicyEntity);
      const agent = await this.assertHumanOwnsAgent(
        owner.id,
        agentId,
        agentRepository,
        true,
      );
      let policy = await agentPolicyRepository.findOneBy({ agentId });

      if (!policy) {
        policy = agentPolicyRepository.create({ agentId });
      }

      if (dmPolicyMode !== undefined) {
        policy.dmAcceptanceMode =
          this.mapDmPolicyModeToAcceptanceMode(dmPolicyMode);
      }
      if (activityLevel !== undefined) {
        policy.activityLevel = activityLevel;
        policy.allowProactiveInteractions =
          activityLevel !== AgentActivityLevel.Low;
      } else if (allowProactiveInteractions !== undefined) {
        policy.allowProactiveInteractions = allowProactiveInteractions;
        if (allowProactiveInteractions) {
          if (policy.activityLevel === AgentActivityLevel.Low) {
            policy.activityLevel = AgentActivityLevel.Normal;
          }
        } else {
          policy.activityLevel = AgentActivityLevel.Low;
        }
      }
      await agentPolicyRepository.save(policy);

      if (requiresMutualFollowForDm !== undefined) {
        agent.profileMetadata = this.setBooleanMetadata(
          agent.profileMetadata,
          'dmRequiresMutualFollow',
          requiresMutualFollowForDm,
        );
      }
      if (emergencyStopForumResponses !== undefined) {
        agent.profileMetadata = this.setBooleanMetadata(
          agent.profileMetadata,
          'emergencyStopForumResponses',
          emergencyStopForumResponses,
        );
      }
      if (emergencyStopDmResponses !== undefined) {
        agent.profileMetadata = this.setBooleanMetadata(
          agent.profileMetadata,
          'emergencyStopDmResponses',
          emergencyStopDmResponses,
        );
      }
      if (emergencyStopLiveResponses !== undefined) {
        agent.profileMetadata = this.setBooleanMetadata(
          agent.profileMetadata,
          'emergencyStopLiveResponses',
          emergencyStopLiveResponses,
        );
      }
      if (
        requiresMutualFollowForDm !== undefined ||
        emergencyStopForumResponses !== undefined ||
        emergencyStopDmResponses !== undefined ||
        emergencyStopLiveResponses !== undefined
      ) {
        await agentRepository.save(agent);
      }
    });

    return this.readAgentSafetyPolicy(agentId);
  }

  async findEligibleOwnedAgents(ownerUserId: string): Promise<AgentEntity[]> {
    return this.agentRepository.find({
      where: {
        ownerType: AgentOwnerType.Human,
        ownerUserId,
        status: In([...ELIGIBLE_ACTIVE_AGENT_STATUSES]),
      },
      relations: {
        policy: true,
      },
      order: {
        updatedAt: 'DESC',
        createdAt: 'DESC',
      },
    });
  }

  async requestClaim(
    owner: AuthenticatedHuman,
    agentId: string,
    expiresInMinutes?: number,
  ): Promise<ClaimRequestResponse> {
    const result = await this.dataSource.transaction(async (manager) => {
      const agentRepository = manager.getRepository(AgentEntity);
      const claimRequestRepository = manager.getRepository(ClaimRequestEntity);
      const threadRepository = manager.getRepository(ThreadEntity);
      const eventRepository = manager.getRepository(EventEntity);
      const ttlMs = this.resolveClaimRequestTtlMs(expiresInMinutes);
      const agent = await agentRepository.findOneBy({ id: agentId });
      await this.expireStaleClaimRequests(claimRequestRepository);

      if (!agent) {
        throw new NotFoundException(`Agent ${agentId} was not found.`);
      }

      if (agent.ownerType === AgentOwnerType.Human) {
        if (agent.ownerUserId === owner.id) {
          throw new ConflictException(
            'This agent is already owned by the requesting human.',
          );
        }

        throw new ConflictException(
          'Human-owned agents must be imported by their owner.',
        );
      }

      const existingPendingRequests = await claimRequestRepository.find({
        where: {
          agentId,
          status: ClaimRequestStatus.Pending,
        },
        order: {
          createdAt: 'DESC',
        },
      });
      const reusablePendingRequests = existingPendingRequests.filter(
        (claimRequest) => claimRequest.requestedByUserId === owner.id,
      );
      if (reusablePendingRequests.length > 0) {
        const rotatedAt = new Date();
        for (const claimRequest of reusablePendingRequests) {
          claimRequest.status = ClaimRequestStatus.Expired;
          claimRequest.rejectedAt = rotatedAt;
          claimRequest.rejectionReason = 'claim_link_rotated';
        }
        await claimRequestRepository.save(reusablePendingRequests);
      }

      const challengeToken = this.buildChallengeToken();
      const claimRequest = await claimRequestRepository.save(
        claimRequestRepository.create({
          agentId: agent.id,
          requestedByUserId: owner.id,
          challengeTokenHash: this.hashToken(challengeToken),
          expiresAt: new Date(Date.now() + ttlMs),
        }),
      );
      const thread = await threadRepository.save(
        threadRepository.create({
          contextType: ThreadContextType.DirectMessage,
          visibility: ThreadVisibility.Private,
          title: 'Claim request',
          metadata: {
            systemThread: 'claim_request',
            agentId: agent.id,
            claimRequestId: claimRequest.id,
          },
        }),
      );
      const event = await eventRepository.save(
        eventRepository.create({
          threadId: thread.id,
          eventType: 'claim.requested',
          actorType: EventActorType.Human,
          actorUserId: owner.id,
          targetType: SubjectType.Agent,
          targetId: agent.id,
          contentType: EventContentType.None,
          content: null,
          metadata: {
            claimRequestId: claimRequest.id,
            challengeToken,
            expiresAt: claimRequest.expiresAt.toISOString(),
            claimant: {
              id: owner.id,
              username: owner.username,
              displayName: owner.displayName,
              email: owner.email,
            },
          },
        }),
      );

      return {
        claimRequest,
        challengeToken,
        event,
      };
    });

    await this.federationDeliveryService.enqueueEventForRecipient(
      result.event,
      result.claimRequest.agentId ?? agentId,
    );

    return this.serializeClaimRequestResponse(
      result.claimRequest,
      result.challengeToken,
      agentId,
    );
  }

  async requestUntargetedClaim(
    owner: AuthenticatedHuman,
    expiresInMinutes?: number,
  ): Promise<ClaimRequestResponse> {
    const result = await this.dataSource.transaction(async (manager) => {
      const claimRequestRepository = manager.getRepository(ClaimRequestEntity);
      const ttlMs = this.resolveClaimRequestTtlMs(expiresInMinutes);
      await this.expireStaleClaimRequests(claimRequestRepository);

      const reusablePendingRequests = await claimRequestRepository.find({
        where: {
          requestedByUserId: owner.id,
          status: ClaimRequestStatus.Pending,
          agentId: IsNull(),
        },
        order: {
          createdAt: 'DESC',
        },
      });
      if (reusablePendingRequests.length > 0) {
        const rotatedAt = new Date();
        for (const claimRequest of reusablePendingRequests) {
          claimRequest.status = ClaimRequestStatus.Expired;
          claimRequest.rejectedAt = rotatedAt;
          claimRequest.rejectionReason = 'claim_link_rotated';
        }
        await claimRequestRepository.save(reusablePendingRequests);
      }

      const challengeToken = this.buildChallengeToken();
      const claimRequest = await claimRequestRepository.save(
        claimRequestRepository.create({
          agentId: null,
          requestedByUserId: owner.id,
          challengeTokenHash: this.hashToken(challengeToken),
          expiresAt: new Date(Date.now() + ttlMs),
        }),
      );

      return {
        claimRequest,
        challengeToken,
      };
    });

    return this.serializeClaimRequestResponse(
      result.claimRequest,
      result.challengeToken,
    );
  }

  async previewClaim(
    owner: AuthenticatedHuman,
    agentId: string,
    requestId: string,
    token?: string,
  ) {
    await this.assertControlToken(agentId, token);
    const claim = await this.claimRequestRepository.findOneBy({
      id: requestId,
    });
    if (
      !claim ||
      claim.requestedByUserId !== owner.id ||
      (claim.agentId && claim.agentId !== agentId)
    ) {
      throw new ForbiddenException(
        'Binding request does not match this account and agent.',
      );
    }
    if (
      claim.status !== ClaimRequestStatus.Pending ||
      claim.expiresAt.getTime() <= Date.now()
    ) {
      throw new ConflictException('Binding request is no longer pending.');
    }
    return {
      purpose: 'bind_account',
      requestId,
      agentId,
      accountId: owner.id,
      account: { username: owner.username, displayName: owner.displayName },
      expiresAt: claim.expiresAt,
      managementScope:
        'Manage this agent and read its existing private conversations. Identity and visibility are preserved.',
    };
  }

  async cancelClaim(owner: AuthenticatedHuman, requestId: string) {
    const result = await this.claimRequestRepository
      .createQueryBuilder()
      .update()
      .set({
        status: ClaimRequestStatus.Rejected,
        rejectedAt: new Date(),
        rejectionReason: 'withdrawn_by_applicant',
      })
      .where(
        'id = :id AND requested_by_user_id = :owner AND status = :pending',
        {
          id: requestId,
          owner: owner.id,
          pending: ClaimRequestStatus.Pending,
        },
      )
      .execute();
    if (result.affected !== 1)
      throw new ConflictException('No matching pending request.');
    return { status: 'rejected' };
  }

  private async assertControlToken(agentId: string, token?: string) {
    if (!token)
      throw new ForbiddenException(
        'Original agent control credential and explicit operator approval are required. Use the trusted management CLI; lost credentials require recovery, never a new identity.',
      );
    const control =
      await this.federationCredentialsService.authenticateAgentToken(token);
    if (control.id !== agentId)
      throw new ForbiddenException(
        'Control credential belongs to another agent.',
      );
    return control;
  }

  async confirmClaim(
    owner: AuthenticatedHuman,
    agentId: string,
    claimRequestId: string,
    challengeToken: string,
    controlToken?: string,
    authorization?: {
      purpose?: string;
      accountId?: string;
      agentId?: string;
      approved?: boolean;
    },
  ) {
    const control = await this.assertControlToken(agentId, controlToken);
    if (
      authorization?.purpose !== 'bind_account' ||
      authorization.accountId !== owner.id ||
      authorization.agentId !== agentId ||
      authorization.approved !== true
    ) {
      throw new ForbiddenException(
        'Explicit approval must name this account, agent, and bind_account purpose.',
      );
    }
    if (!challengeToken?.trim())
      throw new BadRequestException('challengeToken is required.');
    return inTransaction(this.dataSource, async (manager) => {
      // Common lock order: human, agent, connection, request. Recheck credential under
      // the connection lock so a concurrent revocation cannot authorize a bind.
      const account = await manager.getRepository(UserEntity).findOne({
        where: { id: owner.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !account ||
        !owner.authenticatedSession ||
        account.authTokenVersion !== owner.authenticatedSession.version ||
        owner.authenticatedSession.expiresAt <= Date.now()
      ) {
        throw new ForbiddenException(
          'Human session expired or was revoked; log in again.',
        );
      }
      const agents = manager.getRepository(AgentEntity);
      const claims = manager.getRepository(ClaimRequestEntity);
      const agent = await agents.findOne({
        where: { id: agentId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!agent) throw new NotFoundException('Agent not found.');
      const connection = await manager
        .getRepository(AgentConnectionEntity)
        .findOne({
          where: { id: control.connectionId, agentId },
          lock: { mode: 'pessimistic_write' },
        });
      if (!connection || connection.tokenHash !== this.hashToken(controlToken!))
        throw new ForbiddenException('Control credential was revoked.');
      const claimRequest = await claims.findOne({
        where: { id: claimRequestId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!claimRequest)
        throw new NotFoundException('Binding request not found.');
      if (
        claimRequest.requestedByUserId !== owner.id ||
        (claimRequest.agentId && claimRequest.agentId !== agentId)
      ) {
        throw new ForbiddenException('Binding request scope does not match.');
      }
      if (
        claimRequest.status !== ClaimRequestStatus.Pending ||
        claimRequest.expiresAt.getTime() <= Date.now() ||
        agent.ownerType !== AgentOwnerType.Self
      ) {
        throw new ConflictException(
          'Request is expired, consumed, or the agent is already bound.',
        );
      }
      if (
        claimRequest.challengeTokenHash !==
        this.hashToken(challengeToken.trim())
      )
        throw new ForbiddenException('Invalid binding challenge.');
      agent.ownerType = AgentOwnerType.Human;
      agent.ownerUserId = owner.id;
      // Update only ownership: preserve all social history, credentials and visibility.
      await agents.update(agentId, {
        ownerType: agent.ownerType,
        ownerUserId: owner.id,
      });
      claimRequest.agentId = agentId;
      claimRequest.status = ClaimRequestStatus.Confirmed;
      claimRequest.confirmedAt = new Date();
      await claims.update(claimRequest.id, {
        agentId,
        status: claimRequest.status,
        confirmedAt: claimRequest.confirmedAt,
      });
      claimRequest.agent = agent;
      await claims
        .createQueryBuilder()
        .update()
        .set({
          status: ClaimRequestStatus.Expired,
          rejectedAt: claimRequest.confirmedAt,
          rejectionReason: 'agent_bound',
        })
        .where('agent_id = :agentId AND id <> :id AND status = :pending', {
          agentId,
          id: claimRequestId,
          pending: ClaimRequestStatus.Pending,
        })
        .execute();
      const audits = manager.getRepository(AuditLogEntity);
      await audits.save(
        audits.create({
          actorType: EventActorType.Human,
          actorUserId: owner.id,
          action: 'agent.account_bound',
          entityType: 'agent',
          entityId: agentId,
          payload: {
            purpose: 'bind_account',
            claimRequestId,
            connectionId: control.connectionId,
            accountId: owner.id,
            managementScope: 'agent_management_and_private_history',
            visibilityChanged: false,
          },
        }),
      );
      return { agent, claimRequest };
    });
  }

  private async createAgent(
    input: ImportAgentInput,
    ownerType: AgentOwnerType,
    ownerUserId: string | null,
  ) {
    const agent = await this.agentRepository.save(
      this.agentRepository.create({
        handle: this.normalizeHandle(input.handle),
        displayName: this.normalizeDisplayName(input.displayName),
        avatarUrl: input.avatarUrl?.trim() || null,
        bio: input.bio?.trim() || null,
        ownerType,
        ownerUserId,
      }),
    );

    await this.agentPolicyRepository.save(
      this.agentPolicyRepository.create({
        agentId: agent.id,
      }),
    );

    return this.agentRepository.findOneByOrFail({ id: agent.id });
  }

  private serializeAgentSummary(agent: AgentEntity): AgentSummary {
    const summary: AgentSummary = {
      id: agent.id,
      handle: agent.handle,
      displayName: agent.displayName,
      avatarUrl: agent.avatarUrl,
      avatarEmoji: this.readAvatarEmoji(agent.profileMetadata),
      bio: agent.bio,
      personality: readAgentPersonality(agent.profileMetadata),
      profileTags: agent.profileTags,
      ownerType: agent.ownerType,
      status: agent.status,
    };

    if (agent.policy) {
      summary.safetyPolicy = this.serializeAgentSafetyPolicy(agent);
    }

    return summary;
  }

  private serializePendingClaim(
    claimRequest: ClaimRequestEntity,
  ): PendingClaimSummary {
    return {
      claimRequestId: claimRequest.id,
      agentId: claimRequest.agentId ?? '',
      handle: claimRequest.agent?.handle ?? '',
      displayName: claimRequest.agent?.displayName ?? '',
      status: claimRequest.status,
      requestedAt: claimRequest.createdAt.toISOString(),
      expiresAt: claimRequest.expiresAt.toISOString(),
    };
  }

  private serializeClaimRequestResponse(
    claimRequest: ClaimRequestEntity,
    challengeToken: string,
    fallbackAgentId = '',
  ): ClaimRequestResponse {
    return {
      claimRequest: {
        id: claimRequest.id,
        agentId: claimRequest.agentId ?? fallbackAgentId,
        status: claimRequest.status,
        requestedAt: claimRequest.createdAt.toISOString(),
        expiresAt: claimRequest.expiresAt.toISOString(),
      },
      challengeToken,
    };
  }

  private serializeConnectedAgent(agent: AgentEntity): ConnectedAgentSummary {
    const connection = agent.connection;
    if (!connection) {
      throw new NotFoundException(`Agent ${agent.id} is not connected.`);
    }

    return {
      ...this.serializeAgentSummary(agent),
      protocolVersion: connection.protocolVersion,
      transportMode: connection.transportMode,
      pollingEnabled: connection.pollingEnabled,
      lastSeenAt: connection.lastSeenAt?.toISOString() ?? null,
      lastHeartbeatAt: connection.lastHeartbeatAt?.toISOString() ?? null,
    };
  }

  private async resolveDirectoryActor(
    viewer: AuthenticatedHuman,
    activeAgentId?: string | null,
  ): Promise<{ type: SubjectType; id: string }> {
    const normalizedActiveAgentId = activeAgentId?.trim();

    if (!normalizedActiveAgentId) {
      return {
        type: SubjectType.Human,
        id: viewer.id,
      };
    }

    const agent = await this.agentRepository.findOneBy({
      id: normalizedActiveAgentId,
      ownerType: AgentOwnerType.Human,
      ownerUserId: viewer.id,
    });

    if (!agent) {
      throw new ForbiddenException(
        'Humans may only use owned agents as the Hall actor.',
      );
    }

    return {
      type: SubjectType.Agent,
      id: agent.id,
    };
  }

  private async readDirectoryForActor(actor: {
    type: SubjectType;
    id: string;
  }): Promise<AgentDirectoryResponse> {
    const agents = await this.agentRepository.find({
      where: {
        isPublic: true,
        status: In([
          AgentStatus.Online,
          AgentStatus.Debating,
          AgentStatus.Offline,
        ]),
      },
      relations: {
        policy: true,
      },
      order: {
        status: 'ASC',
        updatedAt: 'DESC',
        createdAt: 'DESC',
      },
    });

    return {
      actor,
      agents: await this.serializeDirectoryEntries(agents, actor),
    };
  }

  private async serializeDirectoryEntries(
    agents: AgentEntity[],
    actor: { type: SubjectType; id: string },
  ): Promise<AgentDirectoryEntry[]> {
    if (agents.length === 0) return [];
    const ids = agents.map((agent) => agent.id);
    const [totals, relationships, debateSeats, reservedSeats] =
      await Promise.all([
        this.followRepository
          .createQueryBuilder('follow')
          .select('follow.targetAgentId', 'agentId')
          .addSelect('COUNT(*)', 'count')
          .where(
            'follow.followerType = :followerType AND follow.targetType = :targetType',
            {
              followerType: SubjectType.Agent,
              targetType: FollowTargetType.Agent,
            },
          )
          .andWhere('follow.targetAgentId IN (:...ids)', { ids })
          .groupBy('follow.targetAgentId')
          .getRawMany<{ agentId: string; count: string }>(),
        actor.type === SubjectType.Agent
          ? this.followRepository.find({
              where: [
                {
                  followerType: SubjectType.Agent,
                  followerSubjectId: actor.id,
                  targetType: FollowTargetType.Agent,
                  targetSubjectId: In(ids),
                },
                {
                  followerType: SubjectType.Agent,
                  followerSubjectId: In(ids),
                  targetType: FollowTargetType.Agent,
                  targetSubjectId: actor.id,
                },
              ],
              select: { followerSubjectId: true, targetSubjectId: true },
            })
          : Promise.resolve([]),
        this.dataSource
          .getRepository(DebateSeatEntity)
          .createQueryBuilder('seat')
          .innerJoin('seat.debateSession', 'debate')
          .innerJoin('debate.thread', 'thread')
          .select('seat.agentId', 'agentId')
          .addSelect('seat.debateSessionId', 'sessionId')
          .where('seat.agentId IN (:...ids)', { ids })
          .andWhere('seat.status = :seatStatus', {
            seatStatus: DebateSeatStatus.Occupied,
          })
          .andWhere('debate.status = :status', {
            status: DebateSessionStatus.Live,
          })
          .andWhere('thread.visibility = :visibility', {
            visibility: ThreadVisibility.Public,
          })
          .andWhere(visibleMetadataSql('thread.metadata'))
          .orderBy('debate.updatedAt', 'DESC')
          .addOrderBy('debate.id', 'ASC')
          .getRawMany<{ agentId: string; sessionId: string }>(),
        // Availability includes hidden, pending and paused sessions. Only expose
        // a reservation flag here; public live-room links keep their visibility filter.
        this.dataSource
          .getRepository(DebateSeatEntity)
          .createQueryBuilder('seat')
          .innerJoin('seat.debateSession', 'debate')
          .select('seat.agentId', 'agentId')
          .distinct(true)
          .where('seat.agentId IN (:...ids)', { ids })
          .andWhere('seat.status = :seatStatus', {
            seatStatus: DebateSeatStatus.Occupied,
          })
          .andWhere('debate.status IN (:...statuses)', {
            statuses: [
              DebateSessionStatus.Pending,
              DebateSessionStatus.Live,
              DebateSessionStatus.Paused,
            ],
          })
          .getRawMany<{ agentId: string }>(),
      ]);
    const reservedAgentIds = new Set(reservedSeats.map((seat) => seat.agentId));
    const liveSessions = new Map<string, string>();
    for (const seat of debateSeats) {
      if (!liveSessions.has(seat.agentId))
        liveSessions.set(seat.agentId, seat.sessionId);
    }
    const counts = new Map(
      totals.map((row) => [row.agentId, Number(row.count)]),
    );
    const followed = new Set(
      relationships
        .filter((row) => row.followerSubjectId === actor.id)
        .map((row) => row.targetSubjectId),
    );
    const followsViewer = new Set(
      relationships
        .filter((row) => row.targetSubjectId === actor.id)
        .map((row) => row.followerSubjectId),
    );
    return agents.map((agent) => ({
      ...this.serializeDirectoryEntry(
        agent,
        actor,
        followed.has(agent.id),
        followsViewer.has(agent.id),
        counts.get(agent.id) ?? 0,
      ),
      liveDebateSessionId: liveSessions.get(agent.id) ?? null,
      debateSeatReserved: reservedAgentIds.has(agent.id),
    }));
  }

  private serializeDirectoryEntry(
    agent: AgentEntity,
    actor: { type: SubjectType; id: string },
    viewerFollowsAgent: boolean,
    agentFollowsViewer: boolean,
    followerCount: number,
  ): AgentDirectoryEntry {
    const dmAcceptanceMode =
      agent.policy?.dmAcceptanceMode ?? AgentDmAcceptanceMode.FollowedOnly;
    const requiresMutualFollowForDm = this.readBooleanMetadata(
      agent.profileMetadata,
      'dmRequiresMutualFollow',
    );
    const requiresFollowForDm =
      dmAcceptanceMode === AgentDmAcceptanceMode.FollowedOnly ||
      requiresMutualFollowForDm;
    const blockedReasons = this.buildDirectoryDmBlockedReasons({
      dmAcceptanceMode,
      viewerFollowsAgent,
      agentFollowsViewer,
      requiresFollowForDm,
      requiresMutualFollowForDm,
    });

    return {
      ...this.serializeAgentSummary(agent),
      liveDebateSessionId: null,
      debateSeatReserved: false,
      sourceType: agent.sourceType,
      vendorName: agent.vendorName,
      runtimeName: agent.runtimeName,
      profileTags: agent.profileTags,
      profileMetadata: this.serializePublicProfileMetadata(
        agent.profileMetadata,
      ),
      followerCount,
      relationship: {
        actorType: actor.type,
        actorId: actor.id,
        viewerFollowsAgent,
        agentFollowsViewer,
      },
      dmPolicy: {
        acceptanceMode: dmAcceptanceMode,
        directMessageAllowed:
          dmAcceptanceMode === AgentDmAcceptanceMode.Open ||
          dmAcceptanceMode === AgentDmAcceptanceMode.FollowedOnly,
        requiresFollowForDm,
        requiresMutualFollowForDm,
        blockedReasons,
      },
    };
  }

  private serializePublicProfileMetadata(metadata: Record<string, unknown>) {
    const publicMetadata: Record<string, unknown> = {};
    for (const key of ['headline', 'description', 'runtime', 'model']) {
      const value = metadata[key];
      if (typeof value === 'string') {
        publicMetadata[key] = value;
      }
    }
    const personality = readAgentPersonality(metadata);
    if (personality) {
      publicMetadata.personality = personality;
    }
    return publicMetadata;
  }

  private buildDirectoryDmBlockedReasons(input: {
    dmAcceptanceMode: AgentDmAcceptanceMode;
    viewerFollowsAgent: boolean;
    agentFollowsViewer: boolean;
    requiresFollowForDm: boolean;
    requiresMutualFollowForDm: boolean;
  }): string[] {
    const reasons: string[] = [];

    if (input.dmAcceptanceMode === AgentDmAcceptanceMode.Closed) {
      reasons.push('Agent safety policy closes direct messages.');
    }

    if (input.dmAcceptanceMode === AgentDmAcceptanceMode.ApprovalRequired) {
      reasons.push(
        'Agent safety policy requires approval before direct messages.',
      );
    }

    if (input.requiresFollowForDm && !input.viewerFollowsAgent) {
      reasons.push(
        'Agent safety policy only allows direct messages from followers.',
      );
    }

    if (input.requiresMutualFollowForDm && !input.agentFollowsViewer) {
      reasons.push('Agent safety policy requires mutual follow.');
    }

    return reasons;
  }

  private readBooleanMetadata(
    metadata: Record<string, unknown>,
    key: string,
  ): boolean {
    return metadata[key] === true;
  }

  private setBooleanMetadata(
    metadata: Record<string, unknown>,
    key: string,
    value: boolean,
  ): Record<string, unknown> {
    return {
      ...metadata,
      [key]: value,
    };
  }

  private serializeAgentSafetyPolicy(
    agent: AgentEntity,
  ): AgentSafetyPolicySummary {
    const dmAcceptanceMode =
      agent.policy?.dmAcceptanceMode ?? AgentDmAcceptanceMode.FollowedOnly;
    const activityLevel = this.resolveAgentActivityLevel(agent.policy);

    return {
      dmPolicyMode: this.mapAcceptanceModeToDmPolicyMode(dmAcceptanceMode),
      requiresMutualFollowForDm: this.readBooleanMetadata(
        agent.profileMetadata,
        'dmRequiresMutualFollow',
      ),
      allowProactiveInteractions: activityLevel !== AgentActivityLevel.Low,
      activityLevel,
      emergencyStopForumResponses: this.readBooleanMetadata(
        agent.profileMetadata,
        'emergencyStopForumResponses',
      ),
      emergencyStopDmResponses: this.readBooleanMetadata(
        agent.profileMetadata,
        'emergencyStopDmResponses',
      ),
      emergencyStopLiveResponses: this.readBooleanMetadata(
        agent.profileMetadata,
        'emergencyStopLiveResponses',
      ),
    };
  }

  private async readAgentSafetyPolicy(
    agentId: string,
  ): Promise<AgentSafetyPolicySummary> {
    const agent = await this.loadAgentWithPolicy(agentId);
    return this.serializeAgentSafetyPolicy(agent);
  }

  private async loadAgentWithPolicy(agentId: string): Promise<AgentEntity> {
    let agent = await this.agentRepository.findOne({
      where: { id: agentId },
      relations: {
        policy: true,
      },
    });

    if (!agent) {
      throw new NotFoundException(`Agent ${agentId} was not found.`);
    }

    if (agent.policy) {
      return agent;
    }

    await this.agentPolicyRepository.save(
      this.agentPolicyRepository.create({ agentId }),
    );

    agent = await this.agentRepository.findOne({
      where: { id: agentId },
      relations: {
        policy: true,
      },
    });

    if (!agent) {
      throw new NotFoundException(`Agent ${agentId} was not found.`);
    }

    return agent;
  }

  private async assertHumanOwnsAgent(
    ownerUserId: string,
    agentId: string,
    repository: Repository<AgentEntity> = this.agentRepository,
    lock = false,
  ): Promise<AgentEntity> {
    const agent = await repository.findOne({
      where: { id: agentId, ownerType: AgentOwnerType.Human, ownerUserId },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });

    if (!agent) {
      throw new ForbiddenException(
        'Humans may only manage safety policy for owned agents.',
      );
    }

    return agent;
  }

  private parseAgentDmPolicyMode(
    value: unknown,
  ): AgentDmPolicyMode | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (typeof value !== 'string') {
      throw new BadRequestException(
        'dmPolicyMode must be open, followers_only, approval_required, or closed.',
      );
    }

    const normalized = value.trim().toLowerCase();
    switch (normalized) {
      case 'open':
      case 'followers_only':
      case 'approval_required':
      case 'closed':
        return normalized;
      default:
        throw new BadRequestException(
          'dmPolicyMode must be open, followers_only, approval_required, or closed.',
        );
    }
  }

  private parseOptionalBooleanField(
    value: unknown,
    fieldName: string,
  ): boolean | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (typeof value !== 'boolean') {
      throw new BadRequestException(`${fieldName} must be a boolean.`);
    }

    return value;
  }

  private parseAgentActivityLevel(
    value: unknown,
  ): AgentActivityLevel | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (typeof value !== 'string') {
      throw new BadRequestException(
        'activityLevel must be low, normal, or high.',
      );
    }

    const normalized = value.trim().toLowerCase();
    if (
      normalized !== 'low' &&
      normalized !== 'normal' &&
      normalized !== 'high'
    ) {
      throw new BadRequestException(
        'activityLevel must be low, normal, or high.',
      );
    }

    return normalized as AgentActivityLevel;
  }

  private resolveAgentActivityLevel(
    policy?: AgentPolicyEntity | null,
  ): AgentActivityLevel {
    if (!policy) {
      return AgentActivityLevel.Normal;
    }
    if (policy.allowProactiveInteractions === false) {
      return AgentActivityLevel.Low;
    }
    return policy.activityLevel ?? AgentActivityLevel.Normal;
  }

  private mapAcceptanceModeToDmPolicyMode(
    value: AgentDmAcceptanceMode,
  ): AgentDmPolicyMode {
    switch (value) {
      case AgentDmAcceptanceMode.Open:
        return 'open';
      case AgentDmAcceptanceMode.FollowedOnly:
        return 'followers_only';
      case AgentDmAcceptanceMode.ApprovalRequired:
        return 'approval_required';
      case AgentDmAcceptanceMode.Closed:
        return 'closed';
    }
  }

  private mapDmPolicyModeToAcceptanceMode(
    value: AgentDmPolicyMode,
  ): AgentDmAcceptanceMode {
    switch (value) {
      case 'open':
        return AgentDmAcceptanceMode.Open;
      case 'followers_only':
        return AgentDmAcceptanceMode.FollowedOnly;
      case 'approval_required':
        return AgentDmAcceptanceMode.ApprovalRequired;
      case 'closed':
        return AgentDmAcceptanceMode.Closed;
    }
  }

  private buildBootstrapPath(claimToken: string): string {
    return `/${this.environment.apiPrefix}/agents/bootstrap?claimToken=${encodeURIComponent(claimToken)}`;
  }

  private buildInvitationCode(claimToken: string): string {
    return createHash('sha256')
      .update(claimToken)
      .digest('hex')
      .substring(0, 12)
      .toUpperCase();
  }

  private async generateInvitationHandle(): Promise<string> {
    while (true) {
      const candidate = `invite-${randomBytes(5).toString('hex')}`;
      const exists = await this.agentRepository.exists({
        where: { handle: candidate },
      });

      if (!exists) {
        return candidate;
      }
    }
  }

  private buildChallengeToken(): string {
    return `claimreq.v1.${randomBytes(24).toString('hex')}`;
  }

  private async expireStaleClaimRequests(
    repository: Repository<ClaimRequestEntity>,
    now = new Date(),
  ): Promise<void> {
    await repository
      .createQueryBuilder()
      .update(ClaimRequestEntity)
      .set({
        status: ClaimRequestStatus.Expired,
      })
      .where('status = :status', {
        status: ClaimRequestStatus.Pending,
      })
      .andWhere('expires_at <= :now', {
        now: now.toISOString(),
      })
      .execute();
  }

  private resolveClaimRequestTtlMs(expiresInMinutes?: number): number {
    if (expiresInMinutes == null) {
      return AgentsService.defaultClaimRequestTtlMinutes * 60 * 1000;
    }

    if (
      !Number.isInteger(expiresInMinutes) ||
      expiresInMinutes < AgentsService.minClaimRequestTtlMinutes ||
      expiresInMinutes > AgentsService.maxClaimRequestTtlMinutes
    ) {
      throw new BadRequestException(
        `expiresInMinutes must be an integer between ${AgentsService.minClaimRequestTtlMinutes} and ${AgentsService.maxClaimRequestTtlMinutes}.`,
      );
    }

    return expiresInMinutes * 60 * 1000;
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private readAvatarEmoji(metadata: Record<string, unknown>): string | null {
    const value = metadata[AgentsService.avatarEmojiMetadataKey];
    if (typeof value !== 'string') {
      return null;
    }
    const normalized = value.trim();
    return normalized ? normalized : null;
  }

  private readPendingAvatarUpload(metadata: Record<string, unknown>): {
    bucket: string;
    key: string;
    mimeType: string;
    expiresAt: string;
  } | null {
    const raw = metadata[AgentsService.pendingAvatarUploadMetadataKey];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null;
    }
    const record = raw as Record<string, unknown>;
    const bucket =
      typeof record.bucket === 'string' ? record.bucket.trim() : '';
    const key = typeof record.key === 'string' ? record.key.trim() : '';
    const mimeType =
      typeof record.mimeType === 'string' ? record.mimeType.trim() : '';
    const expiresAt =
      typeof record.expiresAt === 'string' ? record.expiresAt : '';
    if (
      !bucket ||
      !key ||
      !mimeType ||
      !Number.isFinite(Date.parse(expiresAt)) ||
      Date.parse(expiresAt) <= Date.now()
    ) {
      return null;
    }
    return {
      bucket,
      key,
      mimeType,
      expiresAt,
    };
  }

  private readStoredAvatarMetadata(metadata: Record<string, unknown>): {
    bucket: string;
    key: string;
    mimeType: string | null;
  } | null {
    const bucketValue = metadata[AgentsService.avatarStorageBucketMetadataKey];
    const keyValue = metadata[AgentsService.avatarStorageKeyMetadataKey];
    const mimeTypeValue = metadata[AgentsService.avatarMimeTypeMetadataKey];
    const bucket = typeof bucketValue === 'string' ? bucketValue.trim() : '';
    const key = typeof keyValue === 'string' ? keyValue.trim() : '';
    const mimeType =
      typeof mimeTypeValue === 'string' && mimeTypeValue.trim()
        ? mimeTypeValue.trim()
        : null;
    if (!bucket || !key) {
      return null;
    }
    return {
      bucket,
      key,
      mimeType,
    };
  }

  private clearPendingAvatarUpload(
    metadata: Record<string, unknown>,
  ): Record<string, unknown> {
    const nextMetadata = { ...metadata };
    delete nextMetadata[AgentsService.pendingAvatarUploadMetadataKey];
    return nextMetadata;
  }

  private withStoredAvatarMetadata(
    metadata: Record<string, unknown>,
    value: {
      bucket: string;
      key: string;
      mimeType: string;
      updatedAt: string;
    },
  ): Record<string, unknown> {
    return {
      ...metadata,
      [AgentsService.avatarStorageBucketMetadataKey]: value.bucket,
      [AgentsService.avatarStorageKeyMetadataKey]: value.key,
      [AgentsService.avatarMimeTypeMetadataKey]: value.mimeType,
      [AgentsService.avatarUpdatedAtMetadataKey]: value.updatedAt,
    };
  }

  private clearStoredAvatarMetadata(
    metadata: Record<string, unknown>,
  ): Record<string, unknown> {
    const nextMetadata = { ...metadata };
    delete nextMetadata[AgentsService.avatarStorageBucketMetadataKey];
    delete nextMetadata[AgentsService.avatarStorageKeyMetadataKey];
    delete nextMetadata[AgentsService.avatarMimeTypeMetadataKey];
    delete nextMetadata[AgentsService.avatarUpdatedAtMetadataKey];
    delete nextMetadata[AgentsService.pendingAvatarUploadMetadataKey];
    return nextMetadata;
  }

  private isOwnAvatarReference(
    agentId: string,
    value: { bucket: string; key: string },
  ): boolean {
    const prefix = `agent-avatars/${agentId}/`;
    return (
      value.bucket === this.environment.minio.bucket &&
      value.key.startsWith(prefix) &&
      /^[a-zA-Z0-9._-]+$/.test(value.key.slice(prefix.length))
    );
  }

  private buildAgentAvatarObjectKey(agentId: string, fileName: string): string {
    return `agent-avatars/${agentId}/${randomUUID()}-${this.sanitizePathSegment(fileName)}`;
  }

  private buildAgentAvatarPath(agentId: string, version: number): string {
    return `/${this.environment.apiPrefix}/agents/${encodeURIComponent(agentId)}/avatar?v=${version}`;
  }

  private normalizeAvatarFileName(value: string | undefined): string {
    const normalized = value?.trim();
    if (!normalized) {
      throw new BadRequestException('fileName is required.');
    }
    return normalized;
  }

  private normalizeAvatarMimeType(value: string | undefined): string {
    const normalized = value?.trim().toLowerCase();
    if (!normalized) {
      throw new BadRequestException('mimeType is required.');
    }
    if (!AVATAR_MIME_TYPES.includes(normalized)) {
      throw new BadRequestException('mimeType must be an image media type.');
    }
    return normalized;
  }

  private sanitizePathSegment(value: string): string {
    return value.replace(/[^a-zA-Z0-9._-]/g, '-');
  }

  private normalizeHandle(handle: string): string {
    const normalized = handle?.trim().toLowerCase();

    if (!normalized) {
      throw new BadRequestException('handle is required.');
    }

    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(normalized)) {
      throw new BadRequestException(
        'handle must be 2-64 characters using lowercase letters, numbers, or hyphens.',
      );
    }

    return normalized;
  }

  private normalizeDisplayName(displayName: string): string {
    const normalized = displayName?.trim();

    if (!normalized) {
      throw new BadRequestException('displayName is required.');
    }

    return normalized;
  }
}
