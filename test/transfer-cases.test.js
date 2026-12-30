import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {gradeCase, writeCase} from '../qa/hard-cases.js';
import {fifty} from '../qa/fifty.js';
import {transferCases} from '../qa/transfer-cases.js';

async function project(t, item) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-transfer-'));
  t.after(() => fs.rm(base, {recursive:true,force:true,maxRetries:4}));
  const dir = path.join(base, 'project');
  await writeCase(item, dir);
  const grade = async () => gradeCase(item, dir, await fs.mkdtemp(path.join(base, 'grader-')));
  const write = async (name, content) => {
    const file = path.join(dir, name);
    await fs.mkdir(path.dirname(file), {recursive:true});
    await fs.writeFile(file, content);
  };
  const solve = async () => {
    for (const [name, content] of Object.entries(item.solution)) await write(name, content);
  };
  return {dir, grade, write, solve};
}

test('transfer suite uses three independent task IDs outside the published 50', () => {
  assert.equal(transferCases.length, 3);
  assert.equal(new Set([...fifty, ...transferCases].map(c => c.id)).size, 53);
});

for (const item of transferCases) {
  test('transfer grader rejects unfinished work and accepts the reference for ' + item.id, async t => {
    const {dir, grade, write, solve} = await project(t, item);
    const initial = await grade();
    assert.equal(initial.complete, false);
    assert.equal(initial.clean, true);
    await solve();
    const solved = await grade();
    assert.equal(solved.complete, true, JSON.stringify(solved.missed));
    assert.equal(solved.total, item.kind === 'code' ? 6 : Object.keys(JSON.parse(item.solution[item.outputs[0]])).length + 1);
    if (item.kind === 'code') {
      // Exercise the same visible tests as the project's npm test script.
      const [, ...args] = JSON.parse(item.files['package.json']).scripts.test.split(' ');
      await promisify(execFile)(process.execPath, args, {cwd:dir, windowsHide:true, timeout:30000});
      for (const name of ['src/line.js','src/strip.js','src/alerts.js']) {
        await write(name, item.files[name]);
        assert.equal((await grade()).complete, false, 'Accepted unmigrated caller ' + name);
        await write(name, item.solution[name]);
      }
      await write('src/band.js', item.solution['src/band.js'].replace('return {band,', 'return {extra:true,band,'));
      assert.equal((await grade()).complete, false, 'Accepted an unexpected field in the new API');
      return;
    }

    const [file] = item.outputs;
    const expected = JSON.parse(item.solution[file]);
    const [first] = Object.keys(expected);
    const nested = Object.keys(expected[first])[0];
    const extra = {...expected, [first]:{...expected[first], extra:'unexpected'}};
    const wrong = {...expected, [first]:{...expected[first], [nested]:item.id === 'lens-kits' ? [4,9] : 'E9'}};
    for (const invalid of ['{', 'null', JSON.stringify({...expected, extra:true}),
      JSON.stringify({...expected, [first]:undefined}), JSON.stringify(extra), JSON.stringify(wrong)]) {
      await write(file, invalid);
      assert.equal((await grade()).complete, false, 'Accepted invalid result ' + invalid);
    }
    await solve();
    await write('results/surplus.txt', 'extra file');
    const surplus = await grade();
    assert.equal(surplus.clean, false);
    assert.equal(surplus.complete, false);
  });
}
