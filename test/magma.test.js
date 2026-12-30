import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectMagma, MAGMA_URL } from '../server/magma.js';
import { historyWindow } from '../server/chat-summary.js';

test('Only verified Magma chats use the reserved 262K history window', () => {
  const target = { kind:'openai', local:true };
  assert.equal(historyWindow(target), 24000);
  assert.equal(historyWindow({ ...target, magmaContext:262144 }), 262144);
  assert.equal(historyWindow({ ...target, local:false, magmaContext:262144 }), 100000);
  assert.equal(historyWindow({ kind:'gguf' }, 262144), 262144);
});

const health = { status:'ok', model_arch:'muse-glimmer', model:'Muse', engine:'magma', rocblas_wmma:true, hip_graph:true,
  model_file:'Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf', muse_local_rope_only:true };
const identity = { id:'Muse', owned_by:'magma-amd', context_length:262144 };
function service(status = health, item = identity) {
  return async (url, opts) => {
    assert.equal(opts.redirect, 'error');
    assert.ok(opts.signal instanceof AbortSignal);
    assert.equal(opts.body, undefined);
    if (String(url) === 'http://127.0.0.1:3218/health') return Response.json(status);
    assert.equal(String(url), MAGMA_URL + '/models');
    return Response.json({ data:[item] });
  };
}
test('Magma discovery checks the live backend, identity and context on loopback', async () => {
  assert.deepEqual(await inspectMagma(service()), { model:'Muse', context:262144 });
});
test('Magma discovery fails closed on incompatible services', async () => {
  for (const update of [{status:'loading'}, {engine:'other'}, {model_arch:'qwen2'}, {hip_graph:false}, {rocblas_wmma:false},
    {model_file:'Other-Q3.gguf'}, {muse_local_rope_only:undefined}]) {
    assert.equal(await inspectMagma(service({ ...health, ...update })), null);
  }
  for (const update of [{id:'changed'}, {owned_by:'third-party'}, {context_length:262143}, {context_length:'262144'}]) {
    assert.equal(await inspectMagma(service(health, { ...identity, ...update })), null);
  }
});
test('An offline Magma service is optional', async () => {
  assert.equal(await inspectMagma(async () => { throw Error('offline'); }), null);
  assert.equal(await inspectMagma(async () => new Response(null, { status:503 })), null);
});
