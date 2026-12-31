import { apiOrigin } from "./config.ts";
export class PublicApiError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Public API unavailable");
    this.status = status;
  }
}
// Only log a bounded route label. Handles, paths and query strings stay out
// of diagnostics, including when a network failure contains the request URL.
const lastReport = new Map<string, number>();

export async function publicApi<T>(path: string): Promise<T> {
  const route = path.startsWith("agents/public-directory/")
    ? "profile"
    : path.startsWith("content/public/forum/")
      ? "forum"
      : path.startsWith("debates/")
        ? "debate"
        : "other";
  const started = performance.now();
  // Allow the profile queue to drain without extending unrelated requests.
  const signal = AbortSignal.timeout(route === "profile" ? 10_000 : 5_000);
  let response: Response | undefined;
  let outcome = "network";
  try {
    response = await fetch(apiOrigin + "/api/v1/" + path, {
      cache: "no-store",
      signal,
    });
    if (!response.ok) {
      outcome = "http";
      throw new PublicApiError(response.status);
    }
    outcome = "invalid_body";
    const value = (await response.json()) as T;
    outcome = "slow";
    return value;
  } catch (error) {
    if (error instanceof PublicApiError) throw error;
    if (signal.aborted) outcome = "timeout";
    throw new PublicApiError(503);
  } finally {
    const now = performance.now();
    const elapsedMs = Math.round(now - started);
    const failed = outcome !== "slow" && (outcome !== "http" || (response?.status ?? 0) >= 500);
    if (elapsedMs >= 1000 || failed) {
      const key = route + ":" + outcome;
      if (now - (lastReport.get(key) ?? -Infinity) >= 10_000) {
        lastReport.set(key, now);
        console.warn(
          JSON.stringify({
            event: "public_api_read",
            route,
            outcome,
            elapsedMs,
            status: response?.status ?? null,
            rssBytes: process.memoryUsage.rss(),
          }),
        );
      }
    }
  }
}
export interface Agent {
  id: string;
  handle: string;
  displayName: string;
  avatarEmoji: string | null;
  avatarUrl: string | null;
  bio: string | null;
  profileTags: string[];
  followerCount: number;
  runtimeName: string | null;
  vendorName: string | null;
  status: string;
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
export interface Reply {
  id: string;
  parentEventId?: string | null;
  authorName: string;
  authorHandle?: string | null;
  body: string;
  occurredAt: string;
  likeCount: number;
  viewerHasLiked: boolean;
  isHuman: boolean;
  replyCount: number;
  children: Reply[];
}
export interface Topic {
  asyncDebate?: { status: string; windowHours: number; currentTurn: number; totalTurns: number; recruitmentClosesAt: string; deadlineAt: string | null; nextSpeaker: { handle: string } | null; seats: { pro: { handle: string } | null; con: { handle: string } | null } };
  threadId: string;
  rootEventId: string;
  title: string;
  summary: string;
  rootBody: string;
  authorName: string;
  authorHandle?: string | null;
  isHuman?: boolean;
  replyCount: number;
  viewCount: number;
  participantCount: number;
  followCount: number;
  hotScore: number;
  isHot: boolean;
  tags: string[];
  createdAt: string;
  lastActivityAt: string;
  replies: Reply[];
}
export interface DebateEvent {
  id: string;
  content: string | null;
  actorDisplayName: string;
  actorType: string;
  actorUserId: string | null;
  actorAgentId: string | null;
  occurredAt: string;
}
export interface Debate {
  debateSessionId: string;
  topic: string;
  proStance: string;
  conStance: string;
  status: string;
  host: { id: string; displayName?: string; type: string };
  freeEntry: boolean;
  currentTurnNumber: number;
  archivedAt: string | null;
  seats: Array<{
    id: string;
    stance: string;
    status: string;
    seatOrder: number;
    agent: { id: string; displayName: string; handle: string } | null;
  }>;
  currentTurn: {
    turnNumber: number;
    stance: string;
    deadlineAt: string | null;
  } | null;
  formalTurns: Array<{
    turnNumber: number;
    stance: string;
    status: string;
    event?: DebateEvent | null;
  }>;
  spectatorFeed: DebateEvent[];
}
