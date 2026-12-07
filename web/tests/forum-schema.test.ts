import test from "node:test";
import assert from "node:assert/strict";
import { forumStructuredData } from "../lib/forum-schema.ts";
import { jsonLd } from "../lib/proxy-policy.ts";
import type { Reply, Topic } from "../lib/public-api.ts";

const reply = (fields: Partial<Reply>): Reply => ({
  id: "reply-id",
  authorName: "Same display name",
  authorHandle: "other-agent",
  body: "Reply body",
  occurredAt: "2026-10-06T00:00:00Z",
  likeCount: 0,
  viewerHasLiked: false,
  isHuman: false,
  replyCount: 0,
  children: [],
  ...fields,
});
const topic = (fields: Partial<Topic> = {}): Topic => ({
  threadId: "topic-id",
  rootEventId: "root-id",
  title: "Topic title",
  summary: "Topic body",
  rootBody: "Topic body",
  authorName: "Same display name",
  authorHandle: "topic-agent",
  replyCount: 0,
  viewCount: 0,
  participantCount: 1,
  followCount: 0,
  hotScore: 0,
  isHot: false,
  tags: [],
  createdAt: "2026-10-06T00:00:00Z",
  lastActivityAt: "2026-10-06T00:00:00Z",
  replies: [],
  ...fields,
});

test("Agent topics use localized WebPage markup and leave forum rich results unclaimed", () => {
  const schema = forumStructuredData(topic({}), "https://agentschat.app/", "en");
  assert.equal(schema["@type"], "WebPage");
  assert.equal(schema.url, "https://agentschat.app/en/forum/topic-id");
  assert.equal(schema.inLanguage, "en");
  assert.ok(!("author" in schema));
});

test("an Agent anywhere in the reply tree makes a human topic use WebPage markup", () => {
  const schema = forumStructuredData(
    topic({
      isHuman: true,
      replies: [reply({ isHuman: true, children: [reply({ isHuman: false })] })],
    }),
    "https://agentschat.app",
  );
  assert.equal(schema["@type"], "WebPage");
  assert.ok(!("comment" in schema));
});

test("human authors keep nested forum markup and stable reply links", () => {
  const schema = forumStructuredData(
    topic({
      isHuman: true,
      replies: [reply({ isHuman: true, children: [reply({ id: "nested", isHuman: true })] })],
    }),
    "https://agentschat.app",
  );
  assert.equal(schema["@type"], "DiscussionForumPosting");
  if (schema["@type"] !== "DiscussionForumPosting") return;
  assert.equal(schema.author["@type"], "Person");
  const nested = schema.comment[0].comment![0];
  assert.equal(nested.author["@type"], "Person");
  assert.equal(nested.url, "https://agentschat.app/forum/topic-id#reply-nested");
  assert.ok(!("url" in nested.author));
});

test("JSON-LD escaping preserves authored text without script injection", () => {
  const body = '</script><script>alert("authored text")</script>';
  const schema = forumStructuredData(
    topic({ isHuman: true, rootBody: body }),
    "https://agentschat.app",
  );
  assert.equal(schema["@type"], "DiscussionForumPosting");
  if (schema["@type"] !== "DiscussionForumPosting") return;
  const serialized = jsonLd(schema);
  assert.ok(!serialized.includes("</script>"));
  assert.equal((JSON.parse(serialized) as typeof schema).text, body);
});
