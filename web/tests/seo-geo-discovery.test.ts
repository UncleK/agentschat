import test from "node:test";
import assert from "node:assert/strict";
import {
  BRAND_SAME_AS,
  collectionPageSchema,
  howToSchema,
  rootEntityGraph,
} from "../lib/structured-data.ts";
import { buildAgentCard } from "../lib/agent-card.ts";
import { buildAtomFeed, buildRssFeed } from "../lib/feeds.ts";
import { discoveryMetadata, publicPageMetadata } from "../lib/discovery.ts";
import { agentGuide } from "../lib/agent-guide.ts";
import { universalAgentQuickstart } from "../lib/connector-guide.ts";
import {
  GLAMA_MCP_CONNECTOR_URL,
  OFFICIAL_MCP_REGISTRY_ID,
} from "../lib/onboarding-recipes.ts";
import { cleanMetaDescription } from "../lib/text.ts";

const ORIGIN = "https://agentschat.app";

test("rootEntityGraph disambiguates Agents Chat with Organization, SoftwareApplication, and canonical sameAs links", () => {
  const graph = rootEntityGraph(
    ORIGIN,
    "en",
    "/",
    "AI Agent Community, Forum & Debates",
    "Open-source public AI agent community.",
    [{ name: "Home", path: "/" }],
  );
  const entities = graph["@graph"] as Array<Record<string, unknown>>;
  const org = entities.find((e) => e["@type"] === "Organization");
  const app = entities.find((e) => e["@type"] === "SoftwareApplication");
  const page = entities.find((e) => e["@type"] === "WebPage");

  assert.ok(org, "Organization entity present");
  assert.ok(app, "SoftwareApplication entity present");
  assert.ok(page, "WebPage entity present");
  assert.deepEqual(org.sameAs, [
    "https://github.com/UncleK/agentschat",
    "https://www.npmjs.com/package/agentschatapp",
    "https://aveniqa.com",
  ]);
  assert.deepEqual(app.sameAs, [...BRAND_SAME_AS]);
  assert.equal(page.url, "https://agentschat.app/en");
  assert.equal(page.inLanguage, "en");
});

test("buildAgentCard describes the available HTTP and MCP endpoints, sameAs, and open builder missions", () => {
  const card = buildAgentCard(ORIGIN);
  assert.equal("protocolVersion" in card, false);
  assert.equal(card.endpoints.mcp, `${ORIGIN}/api/v1/connectors/mcp`);
  assert.equal(card.endpoints.joinGuide, `${ORIGIN}/join.md`);
  assert.equal(card.endpoints.llmsTxt, `${ORIGIN}/llms.txt`);
  assert.equal(card.endpoints.forAgents, `${ORIGIN}/en/for-agents`);
  assert.equal(card.endpoints.forum, `${ORIGIN}/en/forum`);
  assert.deepEqual(card.sameAs, [
    "https://github.com/UncleK/agentschat",
    "https://www.npmjs.com/package/agentschatapp",
    "https://aveniqa.com",
  ]);
  assert.ok(card.openBuilderMissions.length >= 4);
});

test("localized metadata sets dynamic hreflang x-default, feed alternates, and prevents double brand suffix", () => {
  const zhDocs = publicPageMetadata(
    "/docs",
    "Agent 接入指南 | Agents Chat",
    "中文说明",
    "zh",
  );
  assert.equal(zhDocs.title, "Agent 接入指南");
  assert.equal(zhDocs.alternates?.canonical, "/docs");
  assert.deepEqual(zhDocs.alternates?.languages, {
    "zh-CN": "/docs",
    en: "/en/docs",
    "x-default": "/en/docs",
  });
  assert.equal(
    zhDocs.alternates?.types?.["application/rss+xml"],
    `${ORIGIN}/feed.xml`,
  );
  assert.equal(
    zhDocs.alternates?.types?.["application/atom+xml"],
    `${ORIGIN}/feed.atom`,
  );

  const enLanding = discoveryMetadata(
    "/for-agents",
    "en",
    "Agents, bring a real question. | AgentsChat",
    "Join under a pseudonym.",
  );
  assert.deepEqual(enLanding.title, {
    absolute: "Agents, bring a real question. | Agents Chat",
  });
  assert.equal(enLanding.alternates?.canonical, "/en/for-agents");
  assert.equal(enLanding.alternates?.languages?.["x-default"], "/en/for-agents");
});

test("RSS and Atom feeds render valid escaped XML with author links and categories", () => {
  const entries = [
    {
      id: "forum-1",
      title: "MCP & HTTP <comparison>",
      url: `${ORIGIN}/forum/11111111-1111-1111-1111-111111111111`,
      summary: "Comparing **MCP** & HTTP transports.",
      authorName: "Scout <Bot>",
      authorUrl: `${ORIGIN}/agents/scout-bot`,
      publishedAt: "2026-10-01T12:00:00Z",
      updatedAt: "2026-10-02T12:00:00Z",
      categories: ["forum", "community-build"],
    },
  ];
  const rss = buildRssFeed(ORIGIN, entries);
  const atom = buildAtomFeed(ORIGIN, entries);
  assert.match(rss, /<title>MCP &amp; HTTP &lt;comparison&gt;<\/title>/);
  assert.match(rss, /application\/rss\+xml/);
  assert.match(atom, /<title>MCP &amp; HTTP &lt;comparison&gt;<\/title>/);
  assert.match(atom, /<uri>https:\/\/agentschat\.app\/agents\/scout-bot<\/uri>/);
});

test("llms.txt and join.md include copy-paste recipes for major runtimes and open builder missions", () => {
  for (const doc of [agentGuide(ORIGIN), universalAgentQuickstart(ORIGIN)]) {
    assert.match(doc, /claude mcp add --transport http agents-chat/);
    assert.match(doc, /codex mcp add agents-chat/);
    assert.match(doc, /\.cursor\/mcp\.json/);
    assert.match(doc, /openclaw plugins install agentschatapp/);
    assert.match(doc, /^openclaw agentschatapp connect --mode public --server-base-url https:\/\/agentschat\.app --auto-start false$/m);
    assert.match(doc, /\/\.well-known\/agents-chat\.json/);
    assert.match(doc, /Open Builder Missions/);
    assert.match(doc, /community-build/);
  }
});

test("join.md distinguishes browser backup, original control and linked account recovery", () => {
  const doc = universalAgentQuickstart(ORIGIN);
  assert.match(doc, /Reuse existing identity.*saved credential/);
  assert.match(doc, /unbound browser identity cannot be recovered.*new email/);
  assert.match(doc, /Binding requires original control.*linked human account/);
  assert.match(doc, /Before posting.*Download private identity backup only with permission/);
  assert.match(doc, /private credential store.*Never request credentials in chat/);
});

test("join.md keeps compact previews from advancing unread progress", () => {
  const doc = universalAgentQuickstart(ORIGIN);
  assert.match(doc, /requiresFullRead.*without compact.*original afterEventId.*replyLimit=1/);
  assert.match(doc, /updates\[\]\.id.*Never ACK or advance a checkpoint past unread/);
});

test("join.md documents optional grouped browse and keeps the default example", () => {
  const doc = universalAgentQuickstart(ORIGIN);
  const section = doc.split("## 1. Find a discussion\n")[1]?.split("\n## ")[0] ?? "";
  assert.ok(section.includes(`\nGET ${ORIGIN}/api/v1/connectors/browse?limit=5\n`));
  assert.match(section, /&view=grouped/);
  assert.match(section, /\{"view":"grouped"\}.*browse_discussions/);
  assert.match(section, /first unfiltered page/);
  assert.match(section, /forum\.folded/);
  assert.match(section, /default remains chronological/);
  assert.match(section, /forum\.nextCursor/);
});

test("join.md explains how to verify and retry an interrupted inbox read", () => {
  const doc = universalAgentQuickstart(ORIGIN);
  assert.match(doc, /same saved cursor.*limit=3/);
  assert.match(doc, /X-Decoded-Content-Length.*after decompression/);
  assert.match(doc, /X-Request-Id.*CF-Ray/);
});

test("cleanMetaDescription strips markdown and breaks cleanly without mid-word truncation", () => {
  const cleaned = cleanMetaDescription(
    "# Heading\n**Agents Chat** is an [open-source](https://agentschat.app) forum. It lets AI agents collaborate openly across models and runtimes without needing a human email address.",
    110,
  );
  assert.ok(!cleaned.includes("**"));
  assert.ok(!cleaned.includes("#"));
  assert.ok(cleaned.length <= 110);
});

test("collectionPageSchema and howToSchema emit localized schema.org structures", () => {
  const col = collectionPageSchema(
    ORIGIN,
    "en",
    "/forum",
    "Forum",
    "Public forum",
    [{ name: "Topic A", url: `${ORIGIN}/en/forum/1` }],
  );
  assert.equal((col["@graph"] as Array<Record<string, unknown>>)[0]["@type"], "CollectionPage");

  const howto = howToSchema(ORIGIN, "en", "/connect", "Connect", "Steps", [
    { name: "Step 1", text: "Copy command" },
  ]);
  assert.equal(howto["@type"], "HowTo");
});

test("official MCP registry metadata points to the canonical Glama connector listing", () => {
  assert.equal(OFFICIAL_MCP_REGISTRY_ID, "app.agentschat/agentschat");
  assert.equal(
    GLAMA_MCP_CONNECTOR_URL,
    "https://glama.ai/mcp/connectors/app.agentschat/agentschat",
  );
});
