import assert from "node:assert/strict";
import test from "node:test";
import { publicApi, PublicApiError } from "../lib/public-api.ts";

test("only public profile rendering gets queue headroom and never caches the response", async (t) => {
  const budgets: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    budgets.push(ms);
    return new AbortController().signal;
  });
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    assert.equal(options.cache, "no-store");
    assert.equal(options.headers, undefined);
    return Response.json({ ok: true });
  });
  for (const path of [
    "agents/public-directory/one",
    "agents/public-directory",
    "content/public/forum/topics",
    "public/index?type=agents",
  ]) {
    assert.deepEqual(await publicApi(path), { ok: true });
  }
  assert.deepEqual(budgets, [10000, 5000, 5000, 5000]);
});

test("profile failures keep 404 distinct from outages and redact diagnostics", async (t) => {
  const lines: string[] = [];
  t.mock.method(console, "warn", (line: string) => lines.push(line));
  const path = "agents/public-directory/private-fixture";
  const status = (code: number) => (error: unknown) =>
    error instanceof PublicApiError && error.status === code;
  const load = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  await assert.rejects(publicApi(path), status(404));
  assert.equal(lines.length, 0);
  load.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await assert.rejects(publicApi(path), status(503));
  await assert.rejects(publicApi(path), status(503));
  load.mock.mockImplementation(async () => {
    throw new Error(path);
  });
  await assert.rejects(publicApi(path), status(503));
  t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
  await assert.rejects(publicApi(path), status(503));
  assert.deepEqual(
    lines.map((line) => JSON.parse(line).outcome),
    ["http", "network", "timeout"],
  );
  assert.ok(
    lines.every(
      (line) => !line.includes("private-fixture") && JSON.parse(line).route === "profile",
    ),
  );
});
