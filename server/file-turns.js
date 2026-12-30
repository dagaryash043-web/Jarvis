import fs from 'node:fs/promises';

// Windows refuses to replace a file while it is open. Inside Jarvis, reads
// and replacements of the same file therefore take turns.
const reads=new Map(), replacing=new Map();

export async function readFileInTurn(file) {
  while (replacing.has(file)) await replacing.get(file);
  const reading=fs.readFile(file,'utf8'), open=reads.get(file)||new Set();
  reads.set(file,open.add(reading));
  try {return await reading} finally {
    open.delete(reading);
    if (!open.size && reads.get(file)===open) reads.delete(file);
  }
}

export async function replaceFile(from,to) {
  while (replacing.has(to)) await replacing.get(to);
  const job=(async()=>{
    await Promise.allSettled(reads.get(to)||[]);
    // Other programs, such as a virus scanner, are done after a moment.
    for (let tries=0;;tries++) {
      try {return await fs.rename(from,to)} catch(error) {
        if (tries>=7 || !['EPERM','EACCES','EBUSY'].includes(error.code)) throw error;
        await new Promise(resolve=>setTimeout(resolve,8*2**tries));
      }
    }
  })();
  const done=job.catch(()=>{});
  replacing.set(to,done);
  try {return await job} finally {if (replacing.get(to)===done) replacing.delete(to)}
}
