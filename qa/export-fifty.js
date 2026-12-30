import fs from 'node:fs/promises';
import path from 'node:path';
import {publicPairs,formatReport} from './paired.js';
const [, , source='benchmark.local.json',directory='qa/benchmark-results']=process.argv;
const pairs=publicPairs(JSON.parse(await fs.readFile(source,'utf8')));
await fs.mkdir(directory,{recursive:true});
await fs.writeFile(path.join(directory,'pairs.json'),JSON.stringify(pairs,null,2)+'\n',{flag:'wx'});
await fs.writeFile(path.join(directory,'results.md'),formatReport(pairs),{flag:'wx'});
console.log('Wrote',pairs.length,'pairs. Review the files and document the test environment before sharing.');
