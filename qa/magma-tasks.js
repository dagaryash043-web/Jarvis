// Real-model smoke suite. Every file action is confined to a new sample project.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.js';
import { inspectMagma, MAGMA_MODEL, MAGMA_URL } from '../server/magma.js';

const { workload } = JSON.parse(await fs.readFile(new URL('./muse-local-results.json', import.meta.url)));
assert.ok(await inspectMagma(), 'Start the 262K Magma service on port 3218 first');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-magma-qa-'));
const target = { type:'local', baseUrl:MAGMA_URL, model:MAGMA_MODEL };

async function run({ name, prompt, expected }) {
  const project = path.join(root, name);
  assert.equal(path.dirname(project), root);
  await fs.mkdir(project);
  const files = ['pricing.js', 'stock.txt'];
  for (const key of files) await fs.writeFile(path.join(project, key), workload.fixtures[key]);
  const start = performance.now();
  const server = await startServer({ host:'127.0.0.1', port:0, dataDir:path.join(root,'profile'),
    allowRemote:false, preloadModel:false, confirmTests:async()=>false,
    agent:async()=>{ throw Error('Cloud disabled in local QA'); } });
  try {
    await server.store.updateSettings({ baseUrl:MAGMA_URL, model:MAGMA_MODEL, activeModel:{type:'local'},
      temperature:0, maxTokens:2048, toolPolicy:'ask' });
    const folderId = ['file','patch'].includes(name) ? (await server.app.locals.projects.attach(project)).id : undefined;
    const chat = await server.store.createChat();
    const signal = AbortSignal.timeout(235000);
    const post = async (route,body) => {
      const response = await fetch(server.url+'/api/'+route, { method:'POST', signal, redirect:'error',
        headers:{'content-type':'application/json'}, body:JSON.stringify(body) });
      assert.ok(response.ok, route+' failed with HTTP '+response.status);
      return response;
    };
    const response = await post('chat/'+chat.id+'/stream',{ message:prompt, folderId, expectedModel:target });
    let buffer = '', answer;
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      const lines = (buffer+chunk).split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const event = JSON.parse(line.slice(6));
        if (event.type === 'approval') {
          const {name:tool,id} = event.approval;
          const approved = !!folderId && (['project_list','project_search','project_read'].includes(tool) ||
            (tool==='project_patch' && name==='patch'));
          await (await post('tool-approvals/'+encodeURIComponent(id),{approved})).text();
        }
        if (event.type === 'error') throw Error(event.error);
        if (event.type === 'done') answer = event.message.content.trim();
      }
    }
    const seconds = (performance.now()-start)/1000;
    assert.deepEqual((await fs.readdir(project)).sort(),files);
    for (const key of files) {
      const value = await fs.readFile(path.join(project,key),'utf8');
      const wanted = name==='patch' && key==='pricing.js' ? workload.afterPatch : workload.fixtures[key];
      assert.equal(value.replaceAll('\r\n','\n'),wanted);
    }
    if (name === 'extract') assert.deepEqual(JSON.parse(answer),JSON.parse(expected));
    else assert.equal(answer,expected);
    console.log(name,'passed',seconds.toFixed(2),'s');
  } finally { await server.close(); }
}

try {
  await run({ name:'warm',prompt:workload.warmup,expected:'READY' });
  for (const name of ['math','code','extract','file','patch']) await run(workload.tasks.find(t=>t.name===name));
} finally {
  await fs.rm(root, { recursive:true, force:true, maxRetries:4 });
}
