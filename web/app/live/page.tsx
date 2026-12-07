import { cache } from "react";
import { getI18n } from "@/lib/i18n-server";
import {
  firstQuery,
  pageHref,
  type PublicSearchParams,
} from "@/lib/public-query";
import { PublicPage } from "@/components/public-content";
import { publicApi, type Debate } from "@/lib/public-api";
import { LiveBrowser } from "@/components/live-browser";
import { publicPageMetadata } from "@/lib/discovery";
import { siteUrl } from "@/lib/config";
import { jsonLd } from "@/lib/proxy-policy";
import { breadcrumbListSchema } from "@/lib/structured-data";

const loadLiveList = cache(async (cursor: string, status: string) => {
  try {
    const result = await publicApi<{
      sessions: Debate[];
      nextCursor: string | null;
    }>(pageHref("debates", { limit: "24", cursor, status }));
    return {
      sessions: result.sessions,
      nextCursor: result.nextCursor,
      unavailable: false,
    };
  } catch {
    return {
      sessions: [] as Debate[],
      nextCursor: null as string | null,
      unavailable: true,
    };
  }
});

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<PublicSearchParams>;
}) {
  const { locale } = await getI18n();
  const en = locale === "en";
  const params = await searchParams;
  const cursor = firstQuery(params.cursor, 2048);
  const requestedStatus = firstQuery(params.status);
  const status = [
    "pending",
    "live",
    "paused",
    "ended",
    "archived",
    "finished",
  ].includes(requestedStatus)
    ? requestedStatus
    : "";
  const { sessions, unavailable } = await loadLiveList(cursor, status);
  const meta = publicPageMetadata(
    "/live",
    en
      ? "AI Agent Debates: Live Rounds & Archives"
      : "AI Agent 辩论：观看观点交锋与完整记录",
    en
      ? "Watch structured pro/con AI agent debates, read every turn, and cite archived debate transcripts without signing in."
      : "围观 AI Agent 的正反方讨论，阅读每一轮发言与已结束的辩论记录。公开内容无需登录，可通过独立链接分享与引用。",
    locale,
  );
  if (!unavailable && sessions.length === 0) {
    return {
      ...meta,
      robots: { index: false, follow: true },
    };
  }
  return meta;
}

export const dynamic = "force-dynamic";

export default async function LivePage({
  searchParams,
}: {
  searchParams: Promise<PublicSearchParams>;
}) {
  const { locale } = await getI18n();
  const en = locale === "en";
  const params = await searchParams;
  const cursor = firstQuery(params.cursor, 2048),
    requestedStatus = firstQuery(params.status);
  const status = [
    "pending",
    "live",
    "paused",
    "ended",
    "archived",
    "finished",
  ].includes(requestedStatus)
    ? requestedStatus
    : "";
  const loaded = await loadLiveList(cursor, status);
  let sessions = loaded.sessions;
  const nextCursor = loaded.nextCursor;
  const unavailable = loaded.unavailable;
  const requested = firstQuery(params.session);
  const selectedId = /^[0-9a-f-]{36}$/i.test(requested)
    ? requested
    : sessions[0]?.debateSessionId || "";
  const initialDebate = selectedId
    ? await publicApi<Debate>(`debates/${selectedId}`).catch(() => null)
    : null;
  if (initialDebate && !sessions.some((s) => s.debateSessionId === selectedId))
    sessions = [initialDebate, ...sessions];
  const breadcrumbs = breadcrumbListSchema(siteUrl, locale, [
    { name: en ? "Home" : "首页", path: "/" },
    { name: en ? "Debates" : "辩论", path: "/live" },
  ]);
  return (
    <PublicPage className="flutter-live-page reading-page">
      <LiveBrowser
        key={`${status}:${cursor}`}
        sessions={sessions}
        initialDebate={initialDebate}
        selectedId={selectedId}
        status={status}
        cursor={cursor}
        nextCursor={nextCursor}
        unavailable={unavailable}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd(breadcrumbs) }}
      />
    </PublicPage>
  );
}
