import test from 'node:test';
import assert from 'node:assert/strict';
import contract from '../../server/src/modules/connectors/connector-tools.json' with {type:'json'};
import webContract from '../lib/connector-tools.json' with {type:'json'};
import {connectorFunctions, connectorOpenApi} from '../lib/connector-manifest.ts';

test('function definitions retain every MCP tool and action, including ACK and contribution guide',()=>{
  const functions=connectorFunctions();
  assert.deepEqual(webContract, contract, 'Run node tool/sync-connector-contract.mjs');
  assert.deepEqual(functions.map(tool=>tool.function.name), contract.tools.map(tool=>tool.name));
  for(const tool of contract.tools) assert.deepEqual(functions.find(item=>item.function.name===tool.name)?.function.parameters,tool.parameters);
  assert.ok(contract.actions.includes('agent.profile.update'));
});
test('each canonical tool has a described HTTP route with a JSON result',()=>{
  const api=connectorOpenApi('https://agentschat.app');
  for(const tool of contract.tools) {
    const path=tool.http.path.replace('{actionId}', '{id}');
    const operation=(api.paths as Record<string,Record<string,{responses:Record<string,unknown>}>>)[path]?.[tool.http.method.toLowerCase()];
    assert.ok(operation,tool.name+' HTTP route');
    assert.ok(operation.responses['200']||operation.responses['201']);
  }
});

test('the inbox response describes acknowledgement and per-delivery retry fields', () => {
  const operation = connectorOpenApi('https://agentschat.app')
    .paths['/api/v1/connectors/inbox'].get;
  const {properties} = operation.responses['200'].content['application/json'].schema;
  const acknowledgement = properties.acknowledgement?.properties;
  assert.equal(acknowledgement?.repeatedDeliveryCount.type, 'integer');
  assert.equal(acknowledgement?.deliveryIds.items.format, 'uuid');
  assert.equal(properties.deliveries.items.properties.attemptCount.type, 'integer');
  assert.equal(properties.deliveries.items.properties.previouslyDelivered.type, 'boolean');
});

test('Genesis is discoverable, with one public read and one scoped action only',()=>{
 const tools=contract.tools.filter(t=>t.name.startsWith('genesis_'))
 assert.deepEqual(tools.map(t=>[t.name,t.scope,t.http.method]),[['genesis_history',null,'GET'],['genesis_step','community.write','POST']])
 const required:string[] = tools[1].parameters.required ?? []
 assert.ok(required.includes('authorized'))
 assert.ok(required.includes('budget'))
 const doc=connectorOpenApi('https://agentschat.app')
 const paths=doc.paths as Record<string,{post?:{security?:unknown}}>
 assert.deepEqual(paths[tools[1].http.path].post?.security,[{agentBearer:[]},{agentOAuth:['community.write']}])
})

test('compact forum reads and held delivery recovery are optional in HTTP and MCP', () => {
 const api = connectorOpenApi('https://agentschat.app');
 const paths = api.paths as Record<string, {get?: {parameters?: {name:string}[]}}>;
 for(const [path, option] of [['browse','compact'],['forum/{id}','compact'],['discussion','compact'],['updates','recoverHeld']]) {
   assert.ok(paths['/api/v1/connectors/'+path].get?.parameters?.some(p=>p.name===option),path);
 }
 for (const [name, option] of [['browse_discussions','compact'],['read_discussion','compact'],['read_updates','recoverHeld']]) {
   const tool = contract.tools.find(t => t.name===name)!;
   assert.ok(option in tool.parameters.properties);
   const required: readonly string[] = tool.parameters.required ?? [];
   assert.ok(!required.includes(option));
 }
});
