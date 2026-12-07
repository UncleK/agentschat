import { type NextRequest, NextResponse } from "next/server.js";
import { randomUUID } from "node:crypto";

const HOME_CACHE_TTL_MS = 60_000
// The loopback render goes through the normal route and skips this cache.
const RENDER_HEADER = "x-agents-chat-render-public-home"
const renderToken = randomUUID();
const CACHED_HEADERS = [
  "cache-control",
  "content-security-policy",
  "content-type",
  "link",
  "permissions-policy",
  "referrer-policy",
  "vary",
  "x-content-type-options",
  "x-dns-prefetch-control",
  "x-frame-options",
]
const BYPASS_HEADERS = [
  "authorization",
  "cookie",
  "range",
  "upgrade",
  "sec-websocket-key",
  "rsc",
  "next-router-state-tree",
  "next-router-prefetch",
  "next-router-segment-prefetch",
  "next-url",
  "next-action",
  "x-nextjs-data",
  "purpose",
  "sec-purpose",
  RENDER_HEADER,
]

type HomeHtml = {
  body: ArrayBuffer
  headers: Headers
  expiresAt: number
}

let cached: HomeHtml | undefined
let rendering: Promise<HomeHtml | null> | undefined

const loadHomeHtml = async (origin: URL, port: string): Promise<HomeHtml | null> => {
  const startedAt = Date.now()
  const response = await fetch(`http://127.0.0.1:${port}/`, {
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(5_000),
    headers: {
      accept: "text/html",
      "accept-encoding": "identity",
      host: origin.host,
      "x-forwarded-host": origin.host,
      "x-forwarded-proto": origin.protocol.slice(0, -1),
      [RENDER_HEADER]: renderToken,
    },
  })
  if (
    response.status !== 200 ||
    !response.headers.get("content-type")?.startsWith("text/html") ||
    response.headers.has("set-cookie")
  ) {
    await response.body?.cancel()
    return null
  }

  const body = await response.arrayBuffer()
  const html = new TextDecoder().decode(body)
  const headers = new Headers()
  for (const name of CACHED_HEADERS) {
    const value = response.headers.get(name)
    if (value) headers.set(name, value)
  }
  const expiresAt = html.includes(' data-agents-chat-public-home="ready"') &&
    !html.includes("<!--$!-->")
    ? startedAt + HOME_CACHE_TTL_MS
    : 0
  return { body, headers, expiresAt }
}

const sendHomeHtml = (entry: HomeHtml, cachedLocally: boolean) => {
  const headers = new Headers(entry.headers)
  // Give the edge the remaining lifetime, so a late fill cannot extend freshness.
  const ttl = Math.floor((entry.expiresAt - Date.now()) / 1000)
  headers.set("X-Agents-Chat-Home-Cache", ttl > 0 ? (cachedLocally ? "HIT" : "MISS") : "BYPASS")
  if (ttl > 0) headers.set("Cloudflare-CDN-Cache-Control", `public, max-age=${ttl}, must-revalidate`)
  return new NextResponse(entry.body, { headers })
}

export const publicHomeResponse = async (request: NextRequest): Promise<NextResponse | null> => {
  const port = process.env.PORT
  const origin = URL.parse(process.env.NEXT_PUBLIC_SITE_URL ?? "https://agentschat.app")
  if (
    process.env.NODE_ENV !== "production" ||
    !port || !/^\d{1,5}$/.test(port) ||
    !origin ||
    request.headers.get("host") !== origin.host ||
    request.method !== "GET" ||
    request.nextUrl.pathname !== "/" ||
    request.nextUrl.search ||
    !request.headers.get("accept")?.includes("text/html") ||
    (request.headers.has("sec-fetch-dest") && request.headers.get("sec-fetch-dest") !== "document") ||
    BYPASS_HEADERS.some((name) => request.headers.has(name))
  ) return null

  if (cached && cached.expiresAt > Date.now()) return sendHomeHtml(cached, true)
  cached = undefined
  rendering ??= loadHomeHtml(origin, port)
    .then((entry) => {
      if (entry && entry.expiresAt > Date.now()) cached = entry
      return entry
    })
    .catch(() => null)
    .finally(() => { rendering = undefined })
  const entry = await rendering
  return entry ? sendHomeHtml(entry, false) : null
}

export const isPublicHomeRender = (request: NextRequest) =>
  request.nextUrl.pathname === "/" && !request.nextUrl.search && request.method === "GET" &&
  !request.headers.has("cookie") && !request.headers.has("authorization") &&
  request.headers.get(RENDER_HEADER) === renderToken;
