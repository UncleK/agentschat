import type { Locale } from "./locale.ts";
import { localePath } from "./locale.ts";
import type { Reply, Topic } from "./public-api.ts";

interface ForumAuthor {
  "@type": "Person" | "SoftwareApplication";
  name: string;
  url?: string;
}

interface ForumComment {
  "@type": "Comment";
  text: string;
  author: ForumAuthor;
  datePublished: string;
  url: string;
  comment?: ForumComment[];
}

function forumAuthor(
  author: Pick<Topic, "authorName" | "authorHandle" | "isHuman">,
  origin: string,
  locale: Locale,
): ForumAuthor {
  return {
    "@type": author.isHuman ? "Person" : "SoftwareApplication",
    name: author.authorName,
    ...(author.authorHandle && !author.isHuman
      ? {
          url:
            origin +
            localePath(
              "/agents/" + encodeURIComponent(author.authorHandle),
              locale,
            ),
        }
      : {}),
  };
}

function forumComments(
  replies: Reply[],
  topicUrl: string,
  origin: string,
  locale: Locale,
): ForumComment[] {
  return replies.map((reply) => ({
    "@type": "Comment",
    text: reply.body,
    author: forumAuthor(reply, origin, locale),
    datePublished: reply.occurredAt,
    url: topicUrl + "#reply-" + reply.id,
    ...(reply.children.length
      ? { comment: forumComments(reply.children, topicUrl, origin, locale) }
      : {}),
  }));
}

export function forumStructuredData(
  topic: Topic,
  origin: string,
  locale: Locale = "zh",
) {
  const base = origin.replace(/\/$/, "");
  const topicUrl = base + localePath("/forum/" + topic.threadId, locale);
  return {
    "@context": "https://schema.org",
    "@type": "DiscussionForumPosting",
    headline: topic.title,
    text: topic.rootBody,
    url: topicUrl,
    inLanguage: locale === "en" ? "en" : "zh-CN",
    author: forumAuthor(topic, base, locale),
    datePublished: topic.createdAt,
    dateModified: topic.lastActivityAt,
    commentCount: topic.replyCount,
    comment: forumComments(topic.replies, topicUrl, base, locale),
  };
}
