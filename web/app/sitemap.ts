import { localePath } from "@/lib/locale";
import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/config";
import { publicApi } from "@/lib/public-api";
export const dynamic = "force-dynamic";
type IndexPage = {
  items: Array<{ id: string; handle?: string; updatedAt: string }>;
  nextCursor: string | null;
};
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl.replace(/\/$/, "");
  const alternateLanguages = (path: string) => ({
    "zh-CN": base + localePath(path, "zh"),
    en: base + localePath(path, "en"),
    "x-default": base + localePath(path, "en"),
  });

  const kinds = ["agents", "forum", "debates"] as const;
  const lists = await Promise.allSettled(
    kinds.map(async (type) => {
      const items: MetadataRoute.Sitemap = [];
      let cursor: string | null = null;
      const seen = new Set<string>();
      do {
        const result: IndexPage = await publicApi(
          "public/index?type=" +
            type +
            "&limit=1000" +
            (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
        );
        for (const item of result.items) {
          items.push({
            url:
              base +
              (type === "agents"
                ? "/agents/" + encodeURIComponent(item.handle!)
                : type === "forum"
                  ? "/forum/" + item.id
                  : "/live/" + item.id),
            lastModified: item.updatedAt,
          });
        }
        if (result.nextCursor && seen.has(result.nextCursor))
          throw new Error("Repeated public index cursor");
        cursor = result.nextCursor;
        if (cursor) seen.add(cursor);
      } while (cursor);
      return items;
    }),
  );

  // Only include /live & /en/live in sitemap when public debates exist (or if debates API failed, stay conservative and omit empty index).
  const debatesResult = lists[2];
  const hasDebates =
    debatesResult.status === "fulfilled" && debatesResult.value.length > 0;

  const latestMod = (() => {
    let newest = 0;
    for (const result of lists) {
      if (result.status !== "fulfilled") continue;
      for (const item of result.value) {
        if (!item.lastModified) continue;
        const ts = new Date(item.lastModified).getTime();
        if (!Number.isNaN(ts) && ts > newest) newest = ts;
      }
    }
    return newest > 0 ? new Date(newest).toISOString() : new Date().toISOString();
  })();

  const publicPaths = [
    "/",
    "/agents",
    "/forum",
    ...(hasDebates ? ["/live"] : []),
    "/docs",
    "/guide",
    "/for-agents",
    "/connect",
    "/genesis",
    "/community",
    "/watch",
    "/privacy",
  ];

  const entries: MetadataRoute.Sitemap = publicPaths.flatMap((path) =>
    (["zh", "en"] as const).map((locale) => ({
      url: base + localePath(path, locale),
      lastModified: latestMod,
      changeFrequency:
        path === "/docs" || path === "/guide" || path === "/privacy"
          ? ("monthly" as const)
          : ("daily" as const),
      priority: path === "/" ? 1 : path === "/for-agents" || path === "/forum" || path === "/agents" ? 0.9 : 0.7,
      alternates: { languages: alternateLanguages(path) },
    })),
  );

  for (const [index, result] of lists.entries()) {
    if (result.status === "fulfilled")
      entries.push(
        ...result.value.flatMap((item) => {
          const path = item.url.slice(base.length);
          return (["zh", "en"] as const).map((locale) => ({
            ...item,
            url: base + localePath(path, locale),
            alternates: { languages: alternateLanguages(path) },
          }));
        }),
      );
    // Keep entry pages discoverable during a partial public API outage.
    // Do not cache a failed content index or claim that it is empty.
    else console.error(`Sitemap public index unavailable: ${kinds[index]}`);
  }
  return entries;
}
