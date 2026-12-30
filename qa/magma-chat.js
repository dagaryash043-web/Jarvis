// Isolated Jarvis profile. This only sends synthetic data to loopback.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.js';
import { MAGMA_MODEL, MAGMA_URL } from '../server/magma.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-magma-'));
let server;
try {
  server = await startServer({ host: '127.0.0.1', port: 0, dataDir: root, preloadModel: false, allowRemote: false,
    confirmTests: async () => false, agent: async () => { throw Error('Cloud disabled in QA'); } });
  async function request(route, method = 'GET', body) {
    const res = await fetch(server.url + '/api/' + route, { method, redirect: 'error', signal: AbortSignal.timeout(180000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw Error(route + ' ' + res.status + ' ' + (await res.text()).slice(0,240));
    return res;
  }
  const service = await (await request('magma')).json();
  assert.equal(service.ready, true, 'No 262K Magma server detected');
  assert.equal(service.model, MAGMA_MODEL);
  assert.equal(service.baseUrl, MAGMA_URL);
  assert.equal(service.context, 262144);
  const expectedModel = { type: 'local', baseUrl: MAGMA_URL, model: MAGMA_MODEL };
  const settings = await (await request('settings', 'PUT', { activeModel: { type: 'local' },
    baseUrl: MAGMA_URL, model: MAGMA_MODEL, temperature: 0.7 })).json();
  assert.equal(settings.model, MAGMA_MODEL);
  assert.equal(settings.baseUrl, MAGMA_URL);
  console.log('Discovered and selected the 262K service.');
  const over = await fetch(MAGMA_URL + '/chat/completions', { method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role:'user',content:'Hello' }],
      stream:true, max_tokens:262144 }) });
  assert.equal(over.status, 400);
  await over.text();
  if (process.argv.includes('--speed')) {
    const rates = [];
    for (const seed of [101,102,103]) {
      const start = performance.now();
      const response = await fetch(MAGMA_URL + '/chat/completions', { method:'POST', redirect:'error',
        signal:AbortSignal.timeout(60000), headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ messages:[{role:'user',content:'Explain how thunderstorms form and how they move in detail.'}],
          temperature:0.7, seed, stream:false, max_tokens:256, cache_prompt:false }) });
      assert.equal(response.status, 200);
      const { timings } = await response.json();
      assert.ok(timings.gen_tokens > 32);
      rates.push(timings.gen_tok_per_sec);
      console.log({ seed, generated:timings.gen_tokens, decode:timings.gen_tok_per_sec,
        elapsedSeconds:Math.round(performance.now()-start)/1000 });
    }
    console.log('Median server decode', rates.sort((a,b) => a-b)[1]);
  }
  const chat = await server.store.createChat();
  async function send(message, expected) {
    const res = await request('chat/' + chat.id + '/stream', 'POST', { expectedModel, message });
    let answer, buffer = '';
    for await (const data of res.body.pipeThrough(new TextDecoderStream())) {
      const lines = (buffer + data).split('\n');
      buffer = lines.pop();
      for (const line of lines.filter(line => line.startsWith('data: '))) {
        const ev = JSON.parse(line.slice(6));
        if (ev.type === 'error') throw Error(ev.error);
        if (ev.type === 'approval') {
          await (await request('tool-approvals/' + ev.approval.id, 'POST', { approved: false })).text();
        }
        if (ev.type === 'done') answer = ev.message;
      }
    }
    const stats = await (await fetch(new URL('/stats', MAGMA_URL), { redirect:'error' })).json();
    console.log({ prompt: stats.prompt_tokens, reused: stats.prefix_reused, generated: stats.gen_tokens,
      decode: stats.gen_tok_per_sec, prefill: stats.prompt_tok_per_sec });
    assert.ok(answer?.content?.trim() === expected, 'Unexpected chat answer, length ' + answer?.content?.length);
  }
  await send('The parcel ID is LP4296. Reply only with that ID.', 'LP4296');
  await send('What ID did I just give you? Reply with only the ID.', 'LP4296');
  console.log('Passed overflow handling, chat and multi-turn recall.');
  if (process.argv.includes('--long')) {
    const records = Array.from({length:1200}, (_,i) => 'Record '+i+', bin '+(i*53%191)+', aisle '+(i%13)+'.');
    records[0] += ' Red key is CA812.';
    records[600] += ' Green key is SK673.';
    records[1199] += ' Blue key is BC425.';
    const response = await fetch(MAGMA_URL + '/chat/completions', { method:'POST',redirect:'error',
      signal:AbortSignal.timeout(240000), headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ messages:[{role:'user',content:records.join('\n')+
        '\nWhat are the red, green and blue keys? Return only the three codes in that order.'}],
        temperature:0,stream:false,max_tokens:768,cache_prompt:false }) });
    assert.equal(response.status,200);
    const { timings,choices } = await response.json();
    console.log({ longInput:timings.prompt_tokens, prefill:timings.prompt_tok_per_sec,
      generated:timings.gen_tokens, decode:timings.gen_tok_per_sec });
    assert.ok(timings.prompt_tokens >= 12288);
    assert.match(choices[0].message.content,/CA812[\s\S]*SK673[\s\S]*BC425/);
    console.log('Retrieved all three codes in order across multiple cache wraps.');
  }
} finally {
  await server?.close();
  await fs.rm(root, { recursive:true, force:true, maxRetries:4 });
}
