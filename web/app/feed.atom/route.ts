import { siteUrl } from "@/lib/config";
import { buildAtomFeed } from "@/lib/feeds";
import { loadPublicFeedEntries } from "@/lib/feed-loader";

export const dynamic = "force-dynamic";

export async function GET() {
  const entries = await loadPublicFeedEntries();
  return new Response(buildAtomFeed(siteUrl, entries), {
    headers: {
      "Content-Type": "application/atom+xml; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
