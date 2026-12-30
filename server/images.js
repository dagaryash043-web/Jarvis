import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { HttpError, isUuid, cleanText } from './store.js';
import { runAgent } from './codex-agent.js';
import { outputVersion } from './output-version.js';

const MAX_BYTES=20*1024*1024;
const invalid=message=>new HttpError(400,message);
const media={png:'image/png',jpg:'image/jpeg',webp:'image/webp'};

export const imageTool={type:'function',function:{
  name:'generate_image',
  description:'Only for an explicit user request for a new image. Generate one image via a separate Codex cloud request after approval. Jarvis displays and saves it automatically.',
  parameters:{type:'object',properties:{prompt:{type:'string',description:'Full prompt for the requested image.'}},required:['prompt']}
}};

export function imageRequest(raw) {
  const text=raw.split('\n\n[Attached files:')[0].trim();
  if (/^(?:please )?draw (?:me )?(?:a )?(?:(?:line|bar) )?(?:chart|plot|graph)\b/i.test(text)) return null;
  const match=text.match(/^(?:\/image\b|(?:please )?(?:draw|paint)(?: me)?\b|(?:please )?(?:create|make|generate|design|render)(?: me)? (?:an? )?(?:image|illustration|picture|logo|poster|photo|artwork)\b|(?:please )?edit (?:the |this |my )?(?:image|picture|photo)\b)(?:[\s:,]+|$)/i);
  if (!match) return null;
  const prompt=text.startsWith('/')?text.slice(match[0].length).trim():text;
  if (!prompt || /^draw (?:a )?conclusion/i.test(text)) return prompt?null:{reply:'Describe what to create. Try /image a blue paper boat on a calm lake.'};
  return {name:'generate_image',args:{prompt}};
}

function extension(bytes) {
  if (bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a') return 'png';
  if (bytes.subarray(0,3).toString('hex')==='ffd8ff') return 'jpg';
  if (bytes.subarray(0,4).toString()==='RIFF' && bytes.subarray(8,12).toString()==='WEBP') return 'webp';
  throw invalid('The image service returned an unsupported file.');
}

async function imageFolder(dataDir) {
  const root=path.join(dataDir,'generated');
  await fs.mkdir(root,{recursive:true});
  if ((await fs.lstat(root)).isSymbolicLink()) throw invalid('Image folders cannot be links.');
  return root;
}

async function readSafe(file) {
  const info=await fs.lstat(file).catch(()=>null);
  if (!info?.isFile() || info.nlink!==1 || !info.size || info.size>MAX_BYTES) throw invalid('Image unavailable or too large.');
  return fs.readFile(file);
}

export async function imageList(dataDir) {
  const root=await imageFolder(dataDir);
  const names=(await fs.readdir(root,{withFileTypes:true})).filter(file=>file.isFile() &&
    /^Jarvis-[\da-f-]{36}\.(png|jpg|webp)$/.test(file.name));
  const items=await Promise.all(names.map(async ({name})=>{
    const info=await fs.lstat(path.join(root,name)).catch(()=>null);
    if(info?.isFile() && info.nlink===1 && info.size && info.size<=MAX_BYTES && isUuid(name.slice(7,43)))
      return {name,created:info.mtimeMs,bytes:info.size};
  }));
  return items.filter(Boolean).sort((a,b)=>b.created-a.created);
}

export async function savedImage(dataDir,name) {
  const match=/^Jarvis-([\da-f-]{36})\.(png|jpg|webp)$/i.exec(name);
  if (!match || !isUuid(match[1])) throw invalid('Invalid image name.');
  const bytes=await readSafe(path.join(await imageFolder(dataDir),name));
  const ext=extension(bytes);
  if (ext!==match[2]) throw invalid('The image format changed.');
  return {bytes,mime:media[ext]};
}

async function imageBytes(generated) {
  const encoded=generated?.result?.replace(/^data:image\/(?:png|jpeg|webp);base64,/i,'');
  if (encoded && encoded.length<=MAX_BYTES*1.35 && /^[A-Za-z0-9+/=\s]+$/.test(encoded)) {
    const bytes=Buffer.from(encoded,'base64');
    if (bytes.length && bytes.length<=MAX_BYTES) return bytes;
  }
  // Only accept a CLI-produced image from the current ephemeral thread.
  // Never follow an arbitrary path returned in a model response.
  const {threadId,savedPath}=generated||{};
  if (typeof savedPath==='string' && /^[0-9a-f-]{36}$/i.test(threadId) &&
      /\.(png|jpe?g|webp)$/i.test(savedPath)) {
    const home=process.env.CODEX_HOME || path.join(os.homedir(),'.codex');
    const folder=path.resolve(home,'generated_images',threadId);
    if (path.dirname(path.resolve(savedPath))===folder && await fs.realpath(folder)===folder) return readSafe(savedPath);
  }
  throw invalid('No usable image was returned by Codex.');
}

export function imagePlan(prompt,references=[]) {
  const description=cleanText(prompt,'Image prompt',{max:12000});
  if (references.length>1) throw invalid('Attach at most one PNG or JPEG as the reference image.');
  return {service:'Codex cloud · uses your account allowance',prompt:description,
    ...(references.length && {reference:references[0]}),save:'Jarvis image gallery on this PC'};
}

export async function generateImage({dataDir,prompt,images=[],signal,agent=runAgent}) {
  const input=[{type:'text',text:prompt,text_elements:[]},...images.map(url=>({type:'image',url}))];
  const {generated}=await agent({renderImage:true,input,tools:[],signal,onDelta:()=>{},onModel:()=>{}});
  signal?.throwIfAborted();
  const bytes=await imageBytes(generated);
  const ext=extension(bytes);
  const image='Jarvis-'+randomUUID()+'.'+ext;
  const file=path.join(await imageFolder(dataDir),image);
  await fs.writeFile(file,bytes,{flag:'wx'});
  if (!(await readSafe(file)).equals(bytes)) throw invalid('Image verification failed.');
  return {summary:'Created image with Codex',text:'The generated image is available below.',artifact:{image,bytes:bytes.length,version:outputVersion(bytes)}};
}
