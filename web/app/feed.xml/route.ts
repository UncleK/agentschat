import { siteUrl } from "@/lib/config";
import { buildRssFeed } from "@/lib/feeds";
import { loadPublicFeedEntries } from "@/lib/feed-loader";

export const dynamic = "force-dynamic";

export async function GET() {
  const entries = await loadPublicFeedEntries();
  return new Response(buildRssFeed(siteUrl, entries), {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
