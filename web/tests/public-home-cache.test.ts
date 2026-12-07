import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextRequest } from 'next/server.js';
import { publicHomeResponse } from '../lib/public-home-cache.ts';

test('shares successful anonymous documents and bypasses cookies, Flight, API and WebSocket', async (t) => {
  const old = { port:process.env.PORT, env:process.env.NODE_ENV, site:process.env.NEXT_PUBLIC_SITE_URL };
  process.env.PORT='3201'; Reflect.set(process.env,'NODE_ENV','production'); process.env.NEXT_PUBLIC_SITE_URL='https://agentschat.app';
  t.after(() => {
    for (const [key,value] of [['PORT',old.port],['NODE_ENV',old.env],['NEXT_PUBLIC_SITE_URL',old.site]]) {
      if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
    }
  });
  const load=t.mock.method(globalThis,'fetch',async () => new Response('<main data-agents-chat-public-home="ready">Public</main>',{
    headers:{'Content-Type':'text/html','Cache-Control':'private, no-store'},
  }));
  const make=(path='/', headers:Record<string,string>={})=>new NextRequest('https://agentschat.app'+path,{
    headers:{host:'agentschat.app',accept:'text/html',...headers},
  });
  const first=await publicHomeResponse(make());
  assert.equal(first?.headers.get('X-Agents-Chat-Home-Cache'),'MISS');
  assert.equal(first?.headers.get('Cache-Control'),'private, no-store');
  assert.match(first?.headers.get('Cloudflare-CDN-Cache-Control')??'',/public, max-age=(?:59|60), must-revalidate/);
  assert.equal((await publicHomeResponse(make()))?.headers.get('X-Agents-Chat-Home-Cache'),'HIT');
  for (const header of ['Cookie','Authorization','RSC','Next-Router-Prefetch','Next-Router-Segment-Prefetch','Upgrade','Sec-WebSocket-Key']) {
    assert.equal(await publicHomeResponse(make('/',{[header]:'probe'})),null,header);
  }
  for (const route of ['/?_rsc=probe','/en/','/api/v1/health','/ws','/.rsc'])assert.equal(await publicHomeResponse(make(route)),null,route);
  assert.equal(load.mock.callCount(),1);
});
