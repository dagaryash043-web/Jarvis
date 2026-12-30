// Exercise the entire batch through the public task API with a local provider.
// Each fourth job loses its middle request once. No other stage should repeat.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../server/index.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-batch-'));
const hits = new Map();
const outages = new Set();
let server, active = 0, peak = 0;
const provider = http.createServer(async (req, res) => {
  let raw = '';
  for await (const part of req) raw += part;
  const prompt = JSON.parse(raw).messages.at(-1).content;
  const marker = prompt.match(/id-\d+/)?.[0];
  const stage = prompt.split(' ')[0];
  const key = marker + ' ' + stage;
  hits.set(key, 1 + (hits.get(key) || 0));
  active++;
  peak = Math.max(active, peak);
  await delay(60);
  active--;
  const reply = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  if (!marker) return reply(400, { error: { message: 'Lost the task ID between stages' } });
  if (stage === 'Crosscheck' && Number(marker.slice(3)) % 4 === 0 && !outages.has(marker)) {
    outages.add(marker);
    return reply(503, { error: { message: 'Service unavailable' } });
  }
  reply(200, { choices: [{ message: { content: stage + ' ' + marker } }] });
});

try {
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  server = await startServer({ port: 0, host: '127.0.0.1', dataDir: root, allowRemote: false });
  await server.store.updateSettings({
    activeModel: { type: 'local' }, model: 'sample', toolPolicy: 'ask',
    baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1'
  });
  const objectives = Array.from({ length: 16 }, (_, i) => 'Review id-' + i);
  const response = await fetch(server.url + '/api/agent/tasks', {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      objectives, followups: ['Crosscheck evidence', 'Finish work'], tools: [], wait: true, durable: true
    })
  });
  const { started, error } = await response.json();
  assert.equal(response.status, 200, error);
  assert.equal(started.length, 16);
  for (const [i, task] of started.entries()) {
    assert.equal(task.status, 'done', task.error);
    assert.equal(task.result, 'Finish id-' + i);
    assert.equal(task.completed, 3);
    assert.equal(hits.get('id-' + i + ' Review'), 1);
    assert.equal(hits.get('id-' + i + ' Crosscheck'), i % 4 === 0 ? 2 : 1);
    assert.equal(hits.get('id-' + i + ' Finish'), 1);
  }
  assert.equal(peak, 4);
  assert.equal(outages.size, 4);
  assert.equal(hits.size, 48);
  console.log('16 tasks completed, 48 stages, 4 concurrent workers, 4 successful retries.');
} finally {
  await server?.close();
  provider.closeAllConnections();
  provider.close();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 4 });
}
