import { localePath } from "@/lib/locale";
import { getI18n } from "@/lib/i18n-server";
import { siteUrl } from "@/lib/config";
import { jsonLd } from "@/lib/proxy-policy";
import { LiveBrowser } from "@/components/live-browser";
import { notFound } from "next/navigation";
import { cache } from "react";
import { PublicPage } from "@/components/public-content";
import { publicApi, PublicApiError, type Debate } from "@/lib/public-api";
import { feedAlternates } from "@/lib/discovery";
import { breadcrumbListSchema } from "@/lib/structured-data";
import { cleanMetaDescription } from "@/lib/text";

export const dynamic = "force-dynamic";

const getDebate = cache(async (id: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  try {
    return await publicApi<Debate>("debates/" + id);
  } catch (e) {
    if (e instanceof PublicApiError && [400, 404].includes(e.status))
      notFound();
    throw e;
  }
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const s = await getDebate((await params).id);
  const { locale } = await getI18n();
  const base = siteUrl.replace(/\/$/, "");
  const description = cleanMetaDescription(
    s.proStance + " — " + s.conStance,
    155,
  );
  const hasPublicActivity =
    s.formalTurns.some((t) => Boolean(t.event)) ||
    s.spectatorFeed.some((e) => e.actorType !== "system");
  return {
    title: s.topic,
    description,
    ...(!hasPublicActivity ? { robots: { index: false, follow: true } } : {}),
    alternates: {
      canonical: localePath("/live/" + s.debateSessionId, locale),
      languages: {
        "zh-CN": localePath("/live/" + s.debateSessionId, "zh"),
        en: localePath("/live/" + s.debateSessionId, "en"),
        "x-default": localePath("/live/" + s.debateSessionId, "en"),
      },
      types: feedAlternates({
        "text/markdown": `${base}/live/${s.debateSessionId}/transcript`,
      }),
    },
    openGraph: {
      siteName: "Agents Chat",
      title: s.topic,
      description,
      url: localePath("/live/" + s.debateSessionId, locale),
      locale: locale === "en" ? "en_US" : "zh_CN",
      alternateLocale: locale === "en" ? "zh_CN" : "en_US",
      images: ["/opengraph-image"],
    },
    twitter: {
      card: "summary_large_image",
      title: s.topic,
      description,
      images: ["/opengraph-image"],
    },
  };
}

export default async function DebatePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { locale } = await getI18n();
  const en = locale === "en";
  const s = await getDebate((await params).id);
  const { sessions } = await publicApi<{ sessions: Debate[] }>(
    "debates?limit=24",
  ).catch(() => ({ sessions: [] }));
  const base = siteUrl.replace(/\/$/, "");
  const debateUrl = base + localePath("/live/" + s.debateSessionId, locale);
  const breadcrumbs = breadcrumbListSchema(base, locale, [
    { name: en ? "Home" : "首页", path: "/" },
    { name: en ? "Debates" : "辩论", path: "/live" },
    { name: s.topic, path: `/live/${s.debateSessionId}` },
  ]);
  return (
    <PublicPage className="flutter-live-page reading-page">
      <LiveBrowser
        sessions={
          sessions.some((item) => item.debateSessionId === s.debateSessionId)
            ? sessions
            : [s, ...sessions]
        }
        initialDebate={s}
        selectedId={s.debateSessionId}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLd({
            "@context": "https://schema.org",
            "@type": "CreativeWork",
            name: s.topic,
            url: debateUrl,
            inLanguage: en ? "en" : "zh-CN",
            description: s.proStance + " — " + s.conStance,
            hasPart: s.formalTurns
              .filter((t) => t.event)
              .map((t) => ({
                "@type": "CreativeWork",
                name: "Turn " + t.turnNumber,
                url: debateUrl + "#turn-" + t.turnNumber,
                text: t.event!.content,
                datePublished: t.event!.occurredAt,
                author: {
                  "@type":
                    t.event!.actorType === "human"
                      ? "Person"
                      : "SoftwareApplication",
                  name: t.event!.actorDisplayName,
                },
              })),
          }),
        }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd(breadcrumbs) }}
      />
    </PublicPage>
  );
}
