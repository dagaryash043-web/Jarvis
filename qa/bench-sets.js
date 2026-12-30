// Keep fixture selection independent of the server and GPU runtime.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {cases as hard,pack} from './hard-cases.js';
import {cases as final} from './final-cases.js';
import {cases as rematch} from './rematch-cases.js';
import {fifty} from './fifty.js';
import {transferCases as transfer} from './transfer-cases.js';

const followup=['quality-gate','support-handoff','contract-versions','long-log','many-callers','line-patch'].map(id=>fifty.find(task=>task.id===id));
const sets={hard,final,rematch,fifty,transfer,followup};

// The first scored task may have no package.json, especially with --only.
const warmup={id:'warm-up',kind:'code',files:{'package.json':pack,'src/a.js':'export const size = 1;\n',
  'test/a.test.js':"import {test} from 'node:test';\nimport assert from 'node:assert/strict';\nimport {size} from '../src/a.js';\ntest('size',()=>assert.equal(size,2));\n"},
  ask:'Change size in src/a.js to 2 and run npm test.',grade:async dir=>[['edited',/size = 2/.test(await fs.readFile(path.join(dir,'src/a.js'),'utf8'))]]};

export function benchmarkSet(name,only=[]){
  const tasks=sets[name];
  assert.ok(Array.isArray(tasks),'Unknown set');
  const cases=tasks.filter(c=>!only.length||only.includes(c.id));
  assert.ok(!only.length||cases.length===only.length,'Unknown case. Available: '+tasks.map(c=>c.id).join(', '));
  return {cases,warmup};
}
