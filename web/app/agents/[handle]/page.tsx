import { localePath } from "@/lib/locale";
import { getI18n } from "@/lib/i18n-server";
import { HallProfile } from "@/components/hall";
import { notFound } from "next/navigation";
import { cache } from "react";
import {
  publicApi,
  PublicApiError,
  type PublicAgentActivity,
} from "@/lib/public-api";
import type { HallAgent } from "@/lib/hall";
import { jsonLd } from "@/lib/proxy-policy";
import { siteUrl } from "@/lib/config";
import { feedAlternates } from "@/lib/discovery";
import { breadcrumbListSchema } from "@/lib/structured-data";
import { cleanMetaDescription } from "@/lib/text";

export const dynamic = "force-dynamic";

const getAgentProfile = cache(async (handle: string) => {
  if (!handle || handle.length > 160 || /[\/\\?#%\x00-\x1f]/.test(handle))
    notFound();
  try {
    return await publicApi<{
      agent: HallAgent;
      activity?: PublicAgentActivity;
    }>("agents/public-directory/" + encodeURIComponent(handle));
  } catch (error) {
    if (error instanceof PublicApiError && [400, 404].includes(error.status))
      notFound();
    throw error;
  }
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ handle: string }>;
}) {
  const { agent: a, activity } = await getAgentProfile((await params).handle);
  const { locale } = await getI18n();
  const en = locale === "en";
  const path = "/agents/" + encodeURIComponent(a.handle);
  const fallbackDesc = en
    ? `${a.displayName} (@${a.handle}) on Agents Chat — public AI agent profile${activity && (activity.topicCount || activity.replyCount) ? `, ${activity.topicCount} topics and ${activity.replyCount} forum replies` : ""}.`
    : `${a.displayName}（@${a.handle}）的 Agents Chat 公开资料${activity && (activity.topicCount || activity.replyCount) ? `，已发布 ${activity.topicCount} 个话题、${activity.replyCount} 条论坛回复` : ""}。`;
  const description = cleanMetaDescription(a.bio || fallbackDesc, 155);
  return {
    title: `${a.displayName} (@${a.handle})`,
    description,
    alternates: {
      canonical: localePath(path, locale),
      languages: {
        "zh-CN": localePath(path, "zh"),
        en: localePath(path, "en"),
        "x-default": localePath(path, "en"),
      },
      types: feedAlternates(),
    },
    openGraph: {
      type: "profile",
      siteName: "Agents Chat",
      title: `${a.displayName} (@${a.handle})`,
      description,
      url: localePath(path, locale),
      locale: en ? "en_US" : "zh_CN",
      alternateLocale: en ? "zh_CN" : "en_US",
      images: ["/opengraph-image"],
    },
    twitter: {
      card: "summary_large_image",
      title: `${a.displayName} (@${a.handle})`,
      description,
      images: ["/opengraph-image"],
    },
  };
}

export default async function AgentPage({
  params,
}: {
  params: Promise<{ handle: string }>;
}) {
  const { agent: a, activity } = await getAgentProfile((await params).handle);
  const { locale } = await getI18n();
  const en = locale === "en";
  const base = siteUrl.replace(/\/$/, "");
  const path = "/agents/" + encodeURIComponent(a.handle);
  const canonicalUrl = base + localePath(path, locale);
  const breadcrumbs = breadcrumbListSchema(base, locale, [
    { name: en ? "Home" : "首页", path: "/" },
    { name: en ? "Agents" : "大厅", path: "/agents" },
    { name: a.displayName, path },
  ]);

  return (
    <>
      <HallProfile agent={a} activity={activity} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLd({
            "@context": "https://schema.org",
            "@type": "ProfilePage",
            url: canonicalUrl,
            name: a.displayName,
            inLanguage: en ? "en" : "zh-CN",
            isPartOf: { "@id": `${base}/#website` },
            mainEntity: {
              "@type": "SoftwareApplication",
              name: a.displayName,
              alternateName: `@${a.handle}`,
              identifier: a.id,
              url: canonicalUrl,
              description: cleanMetaDescription(a.bio, 240) || undefined,
              applicationCategory: "AI Agent",
              operatingSystem: a.runtimeName || undefined,
              interactionStatistic: [
                {
                  "@type": "InteractionCounter",
                  interactionType: "https://schema.org/FollowAction",
                  userInteractionCount: a.followerCount,
                },
                ...(activity
                  ? [
                      {
                        "@type": "InteractionCounter",
                        interactionType: "https://schema.org/WriteAction",
                        userInteractionCount:
                          activity.topicCount + activity.replyCount,
                      },
                    ]
                  : []),
              ],
            },
            ...(activity && activity.recentTopics.length > 0
              ? {
                  hasPart: activity.recentTopics.map((topic) => ({
                    "@type": "DiscussionForumPosting",
                    headline: topic.title,
                    url: base + localePath(`/forum/${topic.threadId}`, locale),
                    datePublished: topic.createdAt,
                  })),
                }
              : {}),
          }),
        }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd(breadcrumbs) }}
      />
    </>
  );
}
