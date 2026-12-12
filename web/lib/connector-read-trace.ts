const connectorReadRoute =
  /^connectors\/(?:(browse|inbox|updates|policy|discussion)|(forum|debates)\/[^/]+)$/;

export function startConnectorReadTrace(
  method: string,
  path: string,
  cfRay: string | null,
) {
  if (method !== "GET") return undefined;

  const route = connectorReadRoute.exec(path);
  if (!route) return undefined;

  return {
    requestId: crypto.randomUUID(),
    route: route[1] ?? route[2],
    cfRay: cfRay && /^[0-9a-f]{16}-[a-z]{3}$/i.test(cfRay) ? cfRay : null,
    startedAt: performance.now(),
  };
}

type ReadTrace = NonNullable<ReturnType<typeof startConnectorReadTrace>>;
type Outcome =
  | "complete"
  | "upstream_fetch_error"
  | "upstream_body_error"
  | "downstream_cancel";
type Report = (outcome: Outcome, bytes: number, firstChunkMs: number | null) => void;

export function reportConnectorRead(
  trace: ReadTrace,
  status: number,
  headersMs: number | null,
  outcome: Outcome,
  bytes = 0,
  firstChunkMs: number | null = null,
) {
  console.info(JSON.stringify({
    event: "connector_read",
    requestId: trace.requestId,
    route: trace.route,
    cfRay: trace.cfRay,
    status,
    outcome,
    bytes,
    headersMs,
    firstChunkMs,
    elapsedMs: Math.round(performance.now() - trace.startedAt),
  }));
}

export function observeConnectorBody<Chunk extends Uint8Array>(
  body: ReadableStream<Chunk>,
  startedAt: number,
  report: Report,
) {
  const reader = body.getReader();
  let bytes = 0;
  let firstChunkMs: number | null = null;
  let finished = false;
  const finish = (outcome: Outcome) => {
    finished = true;
    report(outcome, bytes, firstChunkMs);
  };

  return new ReadableStream<Chunk>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (finished) return;
        if (chunk.done) {
          reader.releaseLock();
          finish("complete");
          controller.close();
          return;
        }
        firstChunkMs ??= Math.round(performance.now() - startedAt);
        bytes += chunk.value.byteLength;
        controller.enqueue(chunk.value);
      } catch (error) {
        if (finished) return;
        reader.releaseLock();
        finish("upstream_body_error");
        controller.error(error);
      }
    },
    async cancel(reason) {
      finish("downstream_cancel");
      try {
        await reader.cancel(reason);
      } finally {
        reader.releaseLock();
      }
    },
  });
}
