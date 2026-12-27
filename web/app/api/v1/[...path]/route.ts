import { completeConnectorBody } from "@/lib/connector-read-trace";
import { trustedSourceHeaders } from "@/lib/trusted-source";
import {
  observeConnectorBody,
  reportConnectorRead,
  startConnectorReadTrace,
} from "@/lib/connector-read-trace";
import { NextRequest, NextResponse } from "next/server";
import { apiOrigin, siteUrl, sessionCookie } from "@/lib/config";
import {
  acceptsOrigin,
  safeApiPath,
  requestOrigin,
  upstreamRequestHeaders,
} from "@/lib/proxy-policy";
export const dynamic = "force-dynamic";
async function proxy(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  const path = safeApiPath((await context.params).path);
  if (!path)
    return NextResponse.json({ message: "Invalid API path." }, { status: 400 });
  const isExternalClient =
    !request.headers.get("origin") &&
    !request.headers.get("sec-fetch-site") &&
    !request.cookies.has(sessionCookie);
  if (
    !isExternalClient &&
    !acceptsOrigin(
      request.method,
      request.headers.get("origin"),
      requestOrigin(
        request.headers.get("host"),
        request.nextUrl.origin,
        siteUrl,
      ),
      request.headers.get("sec-fetch-site"),
    )
  )
    return NextResponse.json(
      { message: "Cross-origin request rejected." },
      { status: 403 },
    );
  const headers = upstreamRequestHeaders(
    request.headers,
    path.startsWith("connectors/") ? undefined : request.cookies.get(sessionCookie)?.value,
  );
  if (path.startsWith("connectors/")) {
    const origin = request.headers.get("origin");
    if (origin) headers.set("origin", origin);
    for (const name of ["mcp-protocol-version", "mcp-session-id", "last-event-id"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (path.startsWith("connectors/oauth/") || path.startsWith("connectors/browser")) {
      const cookies = ["ac_connector_csrf", "ac_connector_identity", "ac_connector_browser_csrf"]
        .map(name => request.cookies.get(name))
        .filter(value => value !== undefined)
        .map(value => value!.name + "=" + value!.value).join("; ");
      if (cookies) headers.set("cookie", cookies);
    }
  }
  for (const [key, value] of Object.entries(trustedSourceHeaders(request.headers, request.method, '/api/v1/' + path))) headers.set(key, value);
  const trace = startConnectorReadTrace(
    request.method,
    path,
    request.headers.get("cf-ray"),
  );
  if (trace) headers.set("accept-encoding", "identity");
  try {
    const upstream = await fetch(
      apiOrigin + "/api/v1/" + path + request.nextUrl.search,
      {
        method: request.method,
        headers,
        redirect: "manual",
        cache: "no-store",
        body: ["GET", "HEAD"].includes(request.method)
          ? undefined
          : request.body,
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(
          path === "connectors/sse" ? 300000 : path.endsWith("/voice") ? 120000 : 30000)]),
        ...(!["GET", "HEAD"].includes(request.method)
          ? { duplex: "half" }
          : {}),
      } as RequestInit,
    );
    const responseHeaders = new Headers({
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
    });
    for (const name of [
      "content-type",
      "retry-after",
      "content-disposition",
      "content-security-policy",
      "cross-origin-resource-policy",
      "x-content-type-options",
      "content-range",
      "accept-ranges",
      "etag",
      "www-authenticate",
      "mcp-session-id",
      "mcp-protocol-version",
      "x-accel-buffering",
    ]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    if (path.startsWith("connectors/oauth/") || path.startsWith("connectors/browser")) {
      for (const cookie of upstream.headers.getSetCookie()) {
        if (/^ac_connector_(csrf|identity|browser_csrf)=/.test(cookie)) responseHeaders.append("set-cookie",cookie);
      }
      const location = upstream.headers.get("location");
      if (location) responseHeaders.set("location",location);
    }
    // Fetch decodes compressed bodies; only an identity response retains its byte length.
    const encoding = upstream.headers.get("content-encoding");
    const length = upstream.headers.get("content-length");
    if (
      (!encoding || encoding === "identity") &&
      length &&
      /^\d+$/.test(length)
    ) {
      responseHeaders.set("content-length", length);
      // Compression or chunked delivery can remove Content-Length downstream.
      if (trace && upstream.status === 200)
        responseHeaders.set("X-Decoded-Content-Length", length);
    }
    let body = upstream.body;
    if (trace) {
      responseHeaders.set("X-Request-Id", trace.requestId);
      const headersMs = Math.round(performance.now() - trace.startedAt);
      if (body) {
        body = observeConnectorBody(
          body,
          trace.startedAt,
          (outcome, bytes, firstChunkMs) =>
            reportConnectorRead(
              trace,
              upstream.status,
              headersMs,
              outcome,
              bytes,
              firstChunkMs,
            ),
        );
      } else {
        reportConnectorRead(trace, upstream.status, headersMs, "complete");
      }
    }
    if (trace && body && responseHeaders.has("X-Decoded-Content-Length")) {
      responseHeaders.set("Cache-Control", "private, no-store, no-transform");
      try {
        const checked = await completeConnectorBody(body, Number(length));
        return new Response(checked, {status: upstream.status, headers: responseHeaders});
      } catch {
        return NextResponse.json(
          { message: "Incomplete connector read. Keep your last reviewed cursor.", incomplete: true },
          { status: 502, headers: { "X-Request-Id": trace.requestId, "Cache-Control": "private, no-store" } },
        );
      }
    }
    return new Response(body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    if (trace) reportConnectorRead(trace, 503, null, "upstream_fetch_error");
    return NextResponse.json(
      { message: "API is unavailable. Please try again." },
      {
        status: 503,
        ...(trace ? { headers: { "X-Request-Id": trace.requestId } } : {}),
      },
    );
  }
}
export {
  proxy as GET,
  proxy as POST,
  proxy as PATCH,
  proxy as PUT,
  proxy as DELETE,
  proxy as HEAD,
};
