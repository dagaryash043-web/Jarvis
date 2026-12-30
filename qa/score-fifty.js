import fs from 'node:fs/promises';
import {publicPairs,summary} from './paired.js';
const report=JSON.parse(await fs.readFile(process.argv[2]||'benchmark.local.json','utf8'));
console.table(summary(publicPairs(report)));
