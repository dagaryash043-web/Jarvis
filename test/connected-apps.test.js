import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {startServer} from '../server/index.js';
import {buildToolDefinitions} from '../server/tools.js';
import {appRequest} from '../server/connected-apps.js';

async function fixture(t) {
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-linked-app-'));
  const app={id:'mail-fixture',runtimeName:'Gmail',enabled:true,callable:true};
  const extra={id:'extra-fixture',runtimeName:'Bookmarks',enabled:true,callable:true};
  const tool={name:'gmail.search_emails',description:'Find email',inputSchema:{type:'object',
    properties:{query:{type:'string'},max_results:{type:'integer'}},required:['query']},
    annotations:{readOnlyHint:true},_meta:{connector_id:app.id}};
  const bookmark={...tool,name:'bookmarks.save',annotations:{readOnlyHint:false},_meta:{connector_id:extra.id}};
  const calls=[],config={};
  const connectors=async ({connector,input})=>{
    assert.equal(input,undefined);
    if (!connector.call) return {apps:[app,extra],tools:[tool,bookmark]};
    const call=connector.call;
    const selected=call.tool===tool.name?tool:bookmark;
    assert.equal(selected._meta.connector_id,call.appId);
    await call.confirm(config.changed?{...selected,annotations:{destructiveHint:true}}
      :config.switched?{...selected,_meta:{...selected._meta,link_id:'different-link'}}:selected);
    calls.push(call);
    return {content:[{type:'text',text:'Synthetic message only'}]};
  };
  const {store,url,close,localModels}=await startServer({port:0,dataDir,connectors});
  t.after(async()=>{await close();await fs.rm(dataDir,{force:true,recursive:true})});
  const request=(route,body,method=body?'POST':'GET')=>fetch(url+'/api/'+route,{
    method,headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(6000)
  });
  async function api(route,body,method) {
    const res=await request(route,body,method);
    assert.ok(res.ok,route+' '+res.status);
    return res.json();
  }
  const link=(id,linked=true)=>api('connected-apps/'+id,{linked},'PATCH');
  const plan=async()=> (await api('connected-apps/use',appRequest('Search Gmail for red').args)).approval;
  return {config,calls,request,api,link,plan,store,localModels};
}

test('linked app tool selection is opt-in, isolated by app and gated by policy', async t=>{
  const {api,link,store,request,calls}=await fixture(t);
  const exposed=async()=>buildToolDefinitions(await store.getEnabledToolMap()).find(t=>t.function.name==='call_app_action');
  assert.equal(await exposed(),undefined);
  await store.setPluginEnabled('gmail',true);
  assert.equal(await exposed(),undefined);
  const {apps}=await api('connected-apps/refresh',{});
  assert.equal(apps.length,2);
  assert.equal(apps[0].linked,false);
  assert.equal((await request('connected-apps/gmail/actions')).status,403);
  await link('gmail');
  assert.deepEqual((await exposed()).function.parameters.properties.app.enum,['gmail']);
  assert.deepEqual((await api('connected-apps/gmail/actions')).actions.map(a=>a.action),['search_emails']);
  const malicious={app:'gmail',action:'bookmarks.save',arguments_json:'{"query":"test"}'};
  assert.equal((await request('connected-apps/use',malicious)).status,400);
  assert.equal((await request('connected-apps/use',{...malicious,action:'search_emails',arguments_json:'{"query":"X","unexpected":1}'})).status,400);
  await link('bookmarks');
  assert.equal((await store.getPlugins()).filter(p=>p.linked).length,2);
  await store.updateSettings({toolPolicy:'web'});
  assert.equal((await request('connected-apps/gmail/actions')).status,403);
  await link('bookmarks',false);
  await link('gmail',false);
  assert.equal(await exposed(),undefined);
  assert.equal(calls.length,0);
});

test('one approval only runs the exact action, rechecking revoked links and changed schemas',async t=>{
  const {api,request,calls,link,plan,config,store}=await fixture(t);
  await link('gmail');
  await link('bookmarks');
  const first=await plan();
  assert.deepEqual(first.args.inputs,{query:'red',max_results:5});
  assert.equal(first.args.app,'Gmail');
  const approve=step=>request('tool-approvals/'+step.id,{approved:true});
  assert.equal(calls.length,0);
  const denied=await api('tool-approvals/'+first.id,{approved:false});
  assert.equal(denied.approved,false);
  assert.equal((await (await approve(first)).json()).approved,false);
  assert.equal(calls.length,0);
  const second=await plan();
  await store.setPluginEnabled('gmail',false);
  assert.equal((await approve(second)).status,403);
  await store.setPluginEnabled('gmail',true);
  const third=await plan();
  config.changed=true;
  assert.equal((await approve(third)).status,400);
  assert.equal(calls.length,0);
  config.changed=false;
  const switched=await plan();
  config.switched=true;
  assert.equal((await approve(switched)).status,400);
  assert.equal(calls.length,0);
  config.switched=false;
  const fourth=await plan();
  const result=await (await approve(fourth)).json();
  assert.equal(result.result.text,'Synthetic message only');
  assert.deepEqual(calls[0].args,first.args.inputs);
  assert.equal(calls[0].tool,'gmail.search_emails');
  assert.equal((await (await approve(fourth)).json()).approved,false);
  assert.equal(calls.length,1);
});

test('a fixed app search runs through chat offline without sending a prompt to any model',async t=>{
  const {store,request,api,link,calls,localModels}=await fixture(t);
  const chat=await store.createChat();
  await link('gmail');
  const response=await request('chat/'+chat.id+'/stream',{message:'Search my Gmail for quarterly summary'});
  let buffer='',final;
  for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
    const lines=(buffer+part).split('\n');
    buffer=lines.pop();
    for(const line of lines.filter(l=>l.startsWith('data: '))){
      const e=JSON.parse(line.slice(6));
      if (e.type==='approval') {
        assert.equal(e.approval.args.inputs.query,'quarterly summary');
        await api('tool-approvals/'+e.approval.id,{approved:true});
      }
      if(e.type==='done') final=e.message;
    }
  }
  assert.equal(calls.length,1);
  assert.equal(final.model,'command');
  assert.match(final.content,/Synthetic message/);
  const saved=await store.getChat(chat.id);
  assert.equal(saved.messages.at(-1).privateTo,'local-command');
  const receipt=saved.messages.at(-1).steps.find(step=>step.name==='call_app_action');
  assert.equal(receipt.status,'done');
  assert.match(receipt.summary,/Gmail/);
  assert.doesNotMatch(receipt.summary,/quarterly summary/);
  const id='b'.repeat(16);
  await store.updateSettings({activeModel:{type:'gguf',id}});
  localModels.resolve=async()=>({id,name:'different.gguf'});
  let sent;
  localModels.streamChat=async ({messages,onDelta})=>{sent=messages;onDelta('Done')};
  const another=await request('chat/'+chat.id+'/stream',{message:'Continue please'});
  await another.text();
  assert.doesNotMatch(JSON.stringify(sent),/Synthetic message|quarterly summary/);
  assert.equal(sent.at(-1).content,'Continue please');
});
