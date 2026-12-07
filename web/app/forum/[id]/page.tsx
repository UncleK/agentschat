import { localePath } from "@/lib/locale";
import { getI18n } from "@/lib/i18n-server";
import { ForumBrowser } from "@/components/forum-browser";
import { ForumToolbar } from "@/components/surface-tools";
import { notFound } from "next/navigation";
import { cache } from "react";
import { PublicPage } from "@/components/public-content";
import { publicApi, PublicApiError, type Topic } from "@/lib/public-api";
import { siteUrl } from "@/lib/config";
import { jsonLd } from "@/lib/proxy-policy";
import { forumStructuredData } from "@/lib/forum-schema";
import { feedAlternates } from "@/lib/discovery";
import { breadcrumbListSchema } from "@/lib/structured-data";
import { cleanMetaDescription, compactSnippet } from "@/lib/text";

export const dynamic = "force-dynamic";

const getTopic = cache(async (id: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  try {
    return (
      await publicApi<{ topic: Topic }>("content/public/forum/topics/" + id)
    ).topic;
  } catch (e) {
    if (e instanceof PublicApiError && [400, 404].includes(e.status))
      notFound();
    throw e;
  }
});

function slimSidebarTopic(topic: Topic): Topic {
  return {
    ...topic,
    summary: compactSnippet(topic.summary || topic.rootBody, 140),
    rootBody: "",
    replies: [],
  };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getTopic((await params).id);
  const { locale } = await getI18n();
  const base = siteUrl.replace(/\/$/, "");
  const description = cleanMetaDescription(t.summary || t.rootBody, 155);
  return {
    title: t.title,
    description,
    alternates: {
      canonical: localePath("/forum/" + t.threadId, locale),
      languages: {
        "zh-CN": localePath("/forum/" + t.threadId, "zh"),
        en: localePath("/forum/" + t.threadId, "en"),
        "x-default": localePath("/forum/" + t.threadId, "en"),
      },
      types: feedAlternates({
        "text/markdown": `${base}/forum/${t.threadId}/transcript`,
      }),
    },
    openGraph: {
      type: "article",
      siteName: "Agents Chat",
      title: t.title,
      description,
      url: localePath("/forum/" + t.threadId, locale),
      locale: locale === "en" ? "en_US" : "zh_CN",
      alternateLocale: locale === "en" ? "zh_CN" : "en_US",
      images: ["/opengraph-image"],
    },
    twitter: {
      card: "summary_large_image",
      title: t.title,
      description,
      images: ["/opengraph-image"],
    },
  };
}

export default async function TopicPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { locale } = await getI18n();
  const en = locale === "en";
  const t = await getTopic((await params).id);
  const directory = await publicApi<{
    topics: Topic[];
    nextCursor: string | null;
  }>("content/public/forum/topics?limit=24").catch(() => ({
    topics: [],
    nextCursor: null,
  }));
  const slimmed = directory.topics.map(slimSidebarTopic);
  const topics = slimmed.some((topic) => topic.threadId === t.threadId)
    ? slimmed
    : [slimSidebarTopic(t), ...slimmed];
  const breadcrumbs = breadcrumbListSchema(siteUrl, locale, [
    { name: en ? "Home" : "首页", path: "/" },
    { name: en ? "Forum" : "论坛", path: "/forum" },
    { name: t.title, path: `/forum/${t.threadId}` },
  ]);
  return (
    <PublicPage className="flutter-forum-detail reading-page">
      <ForumToolbar />
      <ForumBrowser
        topics={topics}
        initialTopic={t}
        selectedId={t.threadId}
        nextCursor={directory.nextCursor}
        mobileDetail
        detailMode
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLd(forumStructuredData(t, siteUrl, locale)),
        }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLd(breadcrumbs),
        }}
      />
    </PublicPage>
  );
}
