import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {unzipSync} from 'fflate';

// Python.org's Windows x64 embeddable distribution. Keep its license alongside the runtime.
const pythonZip = 'https://www.python.org/ftp/python/3.14.5/python-3.14.5-embed-amd64.zip';
const digest = 'ba6bd811c4eedb19195cf275770ef127e893d63701e24152606e2cb76f6d876a';
export async function backend(root) {
  const base=path.join(root,'installer/output/backend');
  const candidates=[process.env.JARVIS_MAGMA_ROOT,path.resolve(root,'../Magma'),path.join(root,'release-candidates/Magma')];
  let source;
  for (const dir of candidates.filter(Boolean)) {
    if(await fs.stat(path.join(dir,'magma/engine.py')).catch(()=>false)){source=dir;break}
  }
  if(!source)throw Error('Place Magma next to Jarvis or set JARVIS_MAGMA_ROOT before building the installer.');
  const zip=process.env.JARVIS_PYTHON_ZIP;
  const bytes=zip ? await fs.readFile(zip) : new Uint8Array(await (await fetch(pythonZip,{signal:AbortSignal.timeout(90000)})).arrayBuffer());
  if(createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('Embedded Python checksum failed.');
  const out=path.join(base,'python');
  await fs.mkdir(out,{recursive:true});
  const files=unzipSync(bytes);
  if(!files['python.exe']||!files['LICENSE.txt'])throw Error('Incomplete Python distribution.');
  for(const [name,value] of Object.entries(files)){
    if(!/^[\w.-]+$/.test(name)||name==='..')throw Error('Unexpected runtime file');
    await fs.writeFile(path.join(out,name),value);
  }
  const py=['__init__','engine','blas','gguf','kernels','runtime','sampler','server','tools'].map(n=>'magma/'+n+'.py');
  return [
    {from:out,to:'backend/python',filter:Object.keys(files)},
    {from:source,to:'backend',filter:[...py,'LICENSE','THIRD_PARTY.md']},
    {from:path.join(root,'tools/magma.py'),to:'backend/launch.py'}
  ];
}
