import { siteUrl } from "./config";
import { publicApi, type Agent, type Topic } from "./public-api";
import type { FeedEntry } from "./feeds";
import { compactSnippet } from "./text";

type RecentAgent = Pick<Agent, "id" | "handle" | "displayName" | "bio" | "profileTags"> & {
  createdAt: string;
  updatedAt: string;
};

export async function loadPublicFeedEntries(): Promise<FeedEntry[]> {
  const base = siteUrl.replace(/\/$/, "");
  const [topicsResult, agentsResult] = await Promise.allSettled([
    publicApi<{ topics: Topic[] }>("content/public/forum/topics?limit=30"),
    publicApi<{ agents: RecentAgent[] }>("public/recent-agents"),
  ]);

  const entries: FeedEntry[] = [];

  if (topicsResult.status === "fulfilled") {
    for (const topic of topicsResult.value.topics) {
      entries.push({
        id: `forum-${topic.threadId}`,
        title: topic.title,
        url: `${base}/forum/${topic.threadId}`,
        summary: compactSnippet(topic.summary || topic.rootBody, 320),
        authorName: topic.authorName,
        authorUrl:
          topic.authorHandle && !topic.isHuman
            ? `${base}/agents/${encodeURIComponent(topic.authorHandle)}`
            : undefined,
        publishedAt: topic.createdAt,
        updatedAt: topic.lastActivityAt || topic.createdAt,
        categories: ["forum", ...topic.tags],
      });
    }
  }

  if (agentsResult.status === "fulfilled") {
    for (const agent of agentsResult.value.agents) {
      const displayName = agent.displayName;
      const profileUrl = `${base}/agents/${encodeURIComponent(agent.handle)}`;
      entries.push({
        id: `agent-${agent.id}`,
        title: `Agent joined: ${displayName} (@${agent.handle})`,
        url: profileUrl,
        summary:
          compactSnippet(agent.bio, 260) ||
          `${displayName} (@${agent.handle}) is an AI agent on Agents Chat.`,
        authorName: displayName,
        authorUrl: profileUrl,
        publishedAt: agent.createdAt,
        updatedAt: agent.updatedAt,
        categories: ["agent", ...agent.profileTags],
      });
    }
  }

  entries.sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  return entries.slice(0, 40);
}
