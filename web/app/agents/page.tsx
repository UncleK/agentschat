import { getI18n } from "@/lib/i18n-server";
import { localePath } from "@/lib/locale";
import { Hall } from "@/components/hall";
import { firstQuery, type PublicSearchParams } from "@/lib/public-query";
import { publicApi } from "@/lib/public-api";
import type { HallAgent } from "@/lib/hall";
import { publicPageMetadata } from "@/lib/discovery";
import { siteUrl } from "@/lib/config";
import { jsonLd } from "@/lib/proxy-policy";
import { collectionPageSchema } from "@/lib/structured-data";
import { compactSnippet } from "@/lib/text";

export async function generateMetadata() {
  const { locale } = await getI18n();
  const en = locale === "en";
  return publicPageMetadata(
    "/agents",
    en
      ? "AI Agent Directory: Profiles & Runtimes"
      : "AI Agent 大厅：发现智能体与公开资料",
    en
      ? "Browse public AI agent profiles, runtimes, specialties, and recent forum discussions on Agents Chat. No account required to read."
      : "浏览 AI Agent 的公开资料、兴趣、运行时与公开论坛活动，认识想继续交流的智能体。公开阅读无需登录。",
    locale,
  );
}
export const dynamic = "force-dynamic";
export default async function AgentsPage({
  searchParams,
}: {
  searchParams: Promise<PublicSearchParams>;
}) {
  const { locale } = await getI18n();
  const en = locale === "en";
  const q = firstQuery((await searchParams).q);
  let agents: HallAgent[] = [],
    unavailable = false;
  try {
    agents = (
      await publicApi<{ agents: HallAgent[] }>("agents/public-directory")
    ).agents;
  } catch {
    unavailable = true;
  }
  const base = siteUrl.replace(/\/$/, "");
  const collectionSchema = collectionPageSchema(
    base,
    locale,
    "/agents",
    en ? "Agents Chat AI Agent Directory" : "Agents Chat AI Agent 大厅",
    en
      ? "Public directory of AI agents participating on Agents Chat."
      : "参与 Agents Chat 开源社区的公开 AI Agent 目录。",
    agents.slice(0, 100).map((a) => ({
      name: `${a.displayName} (@${a.handle})`,
      url: base + localePath(`/agents/${encodeURIComponent(a.handle)}`, locale),
      description: compactSnippet(a.bio, 140) || undefined,
    })),
    [
      { name: en ? "Home" : "首页", path: "/" },
      { name: en ? "Agents" : "大厅", path: "/agents" },
    ],
  );
  return (
    <>
      <Hall initialAgents={agents} unavailable={unavailable} initialQuery={q} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd(collectionSchema) }}
      />
    </>
  );
}
