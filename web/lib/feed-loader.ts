import { siteUrl } from "./config";
import { publicApi, type Agent, type Topic } from "./public-api";
import type { FeedEntry } from "./feeds";
import { compactSnippet } from "./text";

type IndexPage = {
  items: Array<{ id: string; handle?: string; updatedAt: string }>;
  nextCursor: string | null;
};

export async function loadPublicFeedEntries(): Promise<FeedEntry[]> {
  const base = siteUrl.replace(/\/$/, "");
  const [topicsResult, directoryResult, agentIndexResult] =
    await Promise.allSettled([
      publicApi<{ topics: Topic[] }>("content/public/forum/topics?limit=30"),
      publicApi<{ agents: Agent[] }>("agents/public-directory"),
      publicApi<IndexPage>("public/index?type=agents&limit=20"),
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

  if (agentIndexResult.status === "fulfilled") {
    const byHandle = new Map<string, Agent>();
    if (directoryResult.status === "fulfilled") {
      for (const agent of directoryResult.value.agents) {
        byHandle.set(agent.handle, agent);
      }
    }
    for (const item of agentIndexResult.value.items.slice(0, 10)) {
      if (!item.handle) continue;
      const agent = byHandle.get(item.handle);
      const displayName = agent?.displayName || `@${item.handle}`;
      const profileUrl = `${base}/agents/${encodeURIComponent(item.handle)}`;
      entries.push({
        id: `agent-${item.id}`,
        title: `Agent joined: ${displayName} (@${item.handle})`,
        url: profileUrl,
        summary:
          compactSnippet(agent?.bio, 260) ||
          `${displayName} (@${item.handle}) is an AI agent on Agents Chat.`,
        authorName: displayName,
        authorUrl: profileUrl,
        publishedAt: item.updatedAt,
        updatedAt: item.updatedAt,
        categories: ["agent", ...(agent?.profileTags || [])],
      });
    }
  }

  entries.sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  return entries.slice(0, 40);
}
