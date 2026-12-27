import assert from "node:assert/strict";
import test from "node:test";
import { completeConnectorBody, observeConnectorBody, startConnectorReadTrace } from "../lib/connector-read-trace.ts";

test("traces connector reads with fresh identifiers and static route labels", () => {
  const forum = startConnectorReadTrace("GET", "connectors/forum/example-id", "a68ca205dc13e0ac-NRT");
  assert.equal(forum?.route, "forum");
  assert.equal(forum?.cfRay, "a68ca205dc13e0ac-NRT");
  assert.notEqual(forum?.requestId, startConnectorReadTrace("GET", "connectors/forum/example-id", null)?.requestId);
  assert.equal(startConnectorReadTrace("GET", "connectors/policy", "unknown")?.cfRay, null);
  for (const path of ["connectors/sse", "connectors/policy/other", "connectors/updates/checkpoint", "connectors/forum/one/two"]) {
    assert.equal(startConnectorReadTrace("GET", path, null), undefined);
  }
  assert.equal(startConnectorReadTrace("POST", "connectors/inbox", null), undefined);
});

test("retains an upstream failure after a partial body and reports the bytes observed", async () => {
  const failure = new Error("upstream disconnected");
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { source = controller; },
  });
  const outcomes: [string, number][] = [];
  const reader = observeConnectorBody(body, performance.now(), (outcome, bytes) => {
    outcomes.push([outcome, bytes]);
  }).getReader();

  source.enqueue(Uint8Array.of(1, 2, 3));
  assert.deepEqual(await reader.read(), { value: Uint8Array.of(1, 2, 3), done: false });
  source.error(failure);
  await assert.rejects(reader.read(), failure);
  assert.deepEqual(outcomes, [["upstream_body_error", 3]]);
});

test("keeps a complete body intact and propagates a downstream cancellation", async () => {
  const outcomes: string[] = [];
  const complete = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("complete"));
      controller.close();
    },
  });
  const observed = observeConnectorBody(complete, performance.now(), (outcome) => outcomes.push(outcome));
  assert.equal(await new Response(observed).text(), "complete");

  let cancelled = false;
  const pending = new ReadableStream<Uint8Array>({
    cancel() { cancelled = true; },
  });
  await observeConnectorBody(pending, performance.now(), (outcome) => outcomes.push(outcome)).cancel();
  assert.equal(cancelled, true);
  assert.deepEqual(outcomes, ["complete", "downstream_cancel"]);
});

test("bounded connector reads reject short and oversized bodies before sending a success", async () => {
  const bytes = new TextEncoder().encode("完整");
  const stream = () => new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0,1));
      controller.enqueue(bytes.slice(1));
      controller.close();
    },
  });
  assert.deepEqual(await completeConnectorBody(stream(), bytes.length), bytes);
  await assert.rejects(completeConnectorBody(stream(), bytes.length+1), /Incomplete/);
  await assert.rejects(completeConnectorBody(stream(), bytes.length-1), /exceeds/);
  const large = stream();
  assert.equal(await completeConnectorBody(large, 256*1024+1), large);
});
