import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { localFunctions, LocalModels } from '../server/local-models.js';
import { buildToolDefinitions } from '../server/tools.js';
import { createApprovals } from '../server/approvals.js';
import { streamOpenAiChat, streamAnthropicChat } from '../server/upstream.js';

function fixture(ttl) {
  const settings = { toolPolicy: 'ask' };
  const tools = { 'web-search': true, 'computer-use': true };
  const gate = createApprovals({
    getRawSettings: async () => settings,
    getEnabledToolMap: async () => ({ ...tools })
  }, ttl);
  const calls = [];
  const run = name => () => { calls.push(name); return { text: 'Done' }; };
  return { gate, settings, tools, calls, run };
}

test('permissions: direct approvals run the exact pending command once', async () => {
  const { gate, calls, run } = fixture();
  const a = await gate.direct('computer_click', { x: 21, y: 13 }, run('first'));
  const b = await gate.direct('computer_click', { x: 55, y: 89 }, run('second'));
  assert.equal(b.approval.args.x, 55);
  assert.deepEqual(calls, []);
  await gate.decide(a.approval.id, false);
  await gate.decide(b.approval.id, true);
  await gate.decide(a.approval.id, true);
  await gate.decide(b.approval.id, true);
  assert.deepEqual(calls, ['second']);
});

test('permissions: off, web only and disabled tools are enforced on the server', async () => {
  const { gate, settings, tools, calls, run } = fixture();
  const pending = await gate.direct('computer_key', { keys: 'enter' }, run('key'));
  settings.toolPolicy = 'off';
  await assert.rejects(gate.decide(pending.approval.id, true), { status: 403 });
  await assert.rejects(gate.direct('web_search', {}, run('web')), { status: 403 });
  settings.toolPolicy = 'web';
  await assert.rejects(gate.direct('computer_type', {}, run('type')), { status: 403 });
  await gate.direct('web_search', {}, run('web'));
  tools['web-search'] = false;
  await assert.rejects(gate.direct('fetch_page', {}, run('page')), { status: 403 });
  assert.deepEqual(calls, ['web']);
});

test('permissions: a model step waits for a decision and expires on cancellation or timeout', async () => {
  const { gate, calls, run } = fixture(100);
  for (const action of ['allow', 'deny', 'stop', 'expire']) {
    const controller = new AbortController();
    const pending = Promise.withResolvers();
    const step = gate.modelStep({
      name: 'web_search', args: { query: 'fixture' }, signal: controller.signal,
      notify: request => { pending.resolve(request); return true; }
    }, run(action));
    const { id } = await pending.promise;
    assert.ok(!calls.includes(action));
    if (action === 'stop') controller.abort();
    if (action === 'expire') await wait(125);
    await gate.decide(id, action !== 'deny');
    await step;
  }
  assert.deepEqual(calls, ['allow']);
});

test('permissions: local GGUF functions use the same one-step approval as cloud calls', async () => {
  const { gate, calls, run } = fixture();
  const pending = Promise.withResolvers();
  const defs = buildToolDefinitions({ 'web-search': true });
  const functions = localFunctions(defs, (name, args) => gate.modelStep({
    name, args, signal: new AbortController().signal, notify: request => { pending.resolve(request); return true; }
  }, run(name)));
  assert.equal(functions.computer_click, undefined);
  const result = functions.web_search.handler({ query: 'sample' });
  const step = await pending.promise;
  assert.equal(step.args.query, 'sample');
  assert.deepEqual(calls, []);
  await gate.decide(step.id, true);
  assert.equal(await result, 'Done');
  assert.deepEqual(calls, ['web_search']);
  assert.equal(localFunctions([], run), undefined);
  const { prior, prompt } = new LocalModels().buildHistory([
    { role: 'user', content: 'Question' }, { role: 'assistant', content: 'Answer' }, { role: 'user', content: 'Continue' }
  ]);
  assert.equal(prompt, 'Continue');
  assert.deepEqual(prior.at(-1).response, ['Answer']);
});

test('local tool output marks omissions and hides internal errors from the model',async()=>{
  const functions=localFunctions(buildToolDefinitions({'web-search':true}),async(name,{query})=>{
    if(query==='internal')throw Error('private system details');
    if(query==='invalid')throw Object.assign(Error('Invalid input'),{expose:true});
    return {text:'a'.repeat(5899)+'🚀'+'b'.repeat(250)};
  });
  const call=query=>functions.web_search.handler({query});
  const text=await call('long');
  assert.ok(text.length<=6000 && text.isWellFormed());
  assert.match(text,/Partial tool result/);
  assert.doesNotMatch(await call('internal'),/private/);
  assert.match(await call('invalid'),/Invalid input/);
});

test('Muse auto-approval stays with opted-in requests and rechecks access between steps', async () => {
  const id = 'b'.repeat(16);
  const settings = { activeModel: { type: 'gguf', id }, toolPolicy: 'ask' };
  const store = {
    permissionRevision: 0,
    getRawSettings: async () => settings,
    updateSettings: async patch => Object.assign(settings, patch),
    getEnabledToolMap: async () => ({ 'web-search': true })
  };
  const gate = createApprovals(store, 1000, () => 'muse-instance');
  const { key } = await gate.enableMuse(id);
  let executed = 0;
  const run = () => { executed++; return { text: 'Done' }; };
  const ask = () => gate.modelStep({
    name: 'web_search', args: {}, signal: new AbortController().signal, notify: () => false
  }, run);
  const controller = new AbortController();
  const step = () => gate.modelStep({
    name: 'web_search', args: {}, signal: controller.signal, museKey: key, notify: () => false
  }, run);
  assert.ok((await ask()).skipped);
  assert.equal((await step()).text, 'Done');
  assert.equal((await gate.direct('web_search', {}, run, key)).text, 'Done');
  controller.abort();
  await assert.rejects(step(), { name: 'AbortError' });
  store.permissionRevision++;
  const pending = await gate.direct('web_search', {}, run, key);
  assert.ok(pending.approval);
  await gate.decide(pending.approval.id, false);
  assert.equal(executed, 2);
});

test('local replies keep asking for approval past the former chat and project step caps', async () => {
  for (const project of [false, true]) {
    const { gate, calls, run, tools } = fixture();
    tools['project-files'] = project;
    const signal = new AbortController().signal;
    const ids = new Set();
    const functions = localFunctions(buildToolDefinitions(tools), (name, args, id) => {
      ids.add(id);
      return gate.modelStep({
        name, args, signal,
        notify: request => {
          gate.decide(request.id, args.query !== 'deny');
          return true;
        }
      }, run(name));
    });
    assert.equal(Boolean(functions.project_read), project);
    for (let i = 0; i < 40; i++) {
      assert.equal(await functions.web_search.handler({ query: String(i) }), 'Done');
    }
    assert.match(await functions.web_search.handler({ query: 'deny' }), /Permission denied/);
    assert.equal(ids.size, 41);
    assert.equal(calls.length, 40);
  }
});

for (const [provider, stream] of [['OpenAI', streamOpenAiChat], ['Anthropic', streamAnthropicChat]]) {
  test(provider + ' labels incomplete results and keeps private exceptions out of the next request', async t=>{
    let requests=0;
    t.mock.method(globalThis,'fetch',async(url,options)=>{
      const payload=JSON.parse(options.body);
      const first=++requests===1;
      const calls=first?['oversize','error'].map(id=>({id,name:'web_search',input:{query:id}})):[];
      if(!first){
        const results=provider==='Anthropic'?payload.messages.at(-1).content:payload.messages.slice(-2);
        assert.equal(results[0].content.length,24000);
        assert.match(results[0].content,/Partial tool result/);
        assert.match(results[1].content,/tool could not run/);
        assert.doesNotMatch(options.body,/private exception/);
      }
      if(provider==='Anthropic')return Response.json({content:first?
        calls.map(call=>({...call,type:'tool_use'})):[{type:'text',text:'Finished'}]});
      return Response.json({choices:[{message:{content:first?'':'Finished',tool_calls:calls.map(call=>({
        id:call.id,type:'function',function:{name:call.name,arguments:JSON.stringify(call.input)}
      }))}}]});
    });
    const result=await stream({baseUrl:'https://fixture.invalid',model:'fixture',
      messages:[{role:'user',content:'test'}],tools:buildToolDefinitions({'web-search':true}),
      executeTool:async(name,{query})=>{
        if(query==='error')throw Error('private exception');
        return {text:'a'.repeat(25000)};
      }});
    assert.equal(result,'Finished');
    assert.equal(requests,2);
  });

  test(provider + ' keeps tools enabled until the answer and honors Stop during a batch', async t => {
    const calls = [];
    const controller = new AbortController();
    let batch = false;
    let requests = 0;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      const { tools } = JSON.parse(options.body);
      assert.ok(tools?.length);
      const round = ++requests;
      const names = batch ? ['first', 'second'] : round <= 10 ? ['step-' + round] : [];
      const messages = names.map(id => ({ id, name: 'web_search', input: { query: id } }));
      if (provider === 'Anthropic') {
        return Response.json({ content: names.length ? messages.map(m => ({ ...m, type: 'tool_use' }))
          : [{ type: 'text', text: 'Finished' }] });
      }
      const tool_calls = messages.map(m => ({
        id: m.id, type: 'function', function: { name: m.name, arguments: JSON.stringify(m.input) }
      }));
      return Response.json({ choices: [{ message: { content: names.length ? '' : 'Finished', tool_calls } }] });
    });
    const options = {
      baseUrl: 'https://fixture.invalid', model: 'fixture', messages: [{ role: 'user', content: 'test' }],
      tools: buildToolDefinitions({ 'web-search': true }), signal: controller.signal,
      executeTool: async (name, args) => {
        calls.push(args.query);
        if (batch) controller.abort();
        return { text: 'Done' };
      }
    };
    assert.equal(await stream(options), 'Finished');
    assert.equal(calls.length, 10);
    assert.equal(requests, 11);
    batch = true;
    await assert.rejects(stream(options), { name: 'AbortError' });
    assert.deepEqual(calls.slice(10), ['first']);
    assert.equal(requests, 12);
  });
}
