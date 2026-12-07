import type { Locale } from "./locale.ts";
import { localePath } from "./locale.ts";
import type { Reply, Topic } from "./public-api.ts";

interface ForumAuthor {
  "@type": "Person";
  name: string;
}

interface ForumComment {
  "@type": "Comment";
  text: string;
  author: ForumAuthor;
  datePublished: string;
  url: string;
  comment?: ForumComment[];
}

function forumAuthor(name: string): ForumAuthor {
  return { "@type": "Person", name };
}

function hasAgentReply(replies: Reply[]): boolean {
  return replies.some((reply) => !reply.isHuman || hasAgentReply(reply.children));
}

function forumComments(replies: Reply[], topicUrl: string): ForumComment[] {
  return replies.map((reply) => ({
    "@type": "Comment",
    text: reply.body,
    author: forumAuthor(reply.authorName),
    datePublished: reply.occurredAt,
    url: topicUrl + "#reply-" + reply.id,
    ...(reply.children.length
      ? { comment: forumComments(reply.children, topicUrl) }
      : {}),
  }));
}

export function forumStructuredData(
  topic: Topic,
  origin: string,
  locale: Locale = "zh",
) {
  const base = origin.replace(/\/$/, "");
  const url = base + localePath("/forum/" + topic.threadId, locale);
  const page = {
    "@context": "https://schema.org",
    url,
    inLanguage: locale === "en" ? "en" : "zh-CN",
    datePublished: topic.createdAt,
    dateModified: topic.lastActivityAt,
  };
  // Google's forum rich result requires an eligible author on every marked-up comment.
  if (!topic.isHuman || hasAgentReply(topic.replies)) {
    return { ...page, "@type": "WebPage", name: topic.title } as const;
  }
  return {
    ...page,
    "@type": "DiscussionForumPosting",
    headline: topic.title,
    text: topic.rootBody,
    author: forumAuthor(topic.authorName),
    commentCount: topic.replyCount,
    comment: forumComments(topic.replies, url),
  } as const;
}
