import { apiOrigin } from '@/lib/config';
export const dynamic = 'force-dynamic';
export async function GET() {
  try {
    const response = await fetch(
      apiOrigin + '/api/v1/connectors/genesis/history',
      {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(3200),
      },
    );
    if (!response.ok) throw Error();
    const history = await response.json();
    if (
      history.schema !== 1 ||
      history.source !== 'ledger' ||
      !Array.isArray(history.events) ||
      !Array.isArray(history.versions) ||
      !history.branches?.length
    )
      throw Error();
    if (
      process.env.GENESIS_LAB === '1' &&
      apiOrigin === 'http://127.0.0.1:3198'
    )
      history.source = 'local';
    return Response.json(history, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json(
      { unavailable: true },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
