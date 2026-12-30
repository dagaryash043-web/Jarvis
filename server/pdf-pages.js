import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {HttpError} from './store.js';

const invalid=message=>new HttpError(400,message);
const maxPages=1000;

// Use one-based file and page numbers in requests and approval prompts.
export function pagePlan(spec,counts){
  if(typeof spec!=='string' || !spec.trim() || spec.length>16000)throw invalid('Provide a PDF page order or use all.');
  const order=[];
  const lines=/^all$/i.test(spec.trim())?counts.map((_,i)=>(i+1)+': all'):spec.trim().split(/\r?\n/);
  for(const line of lines){
    if(!line.trim())continue;
    const match=/^\s*(?:(\d+)\s*:\s*)?([^@]+?)(?:\s*@\s*(90|180|270|0))?\s*$/.exec(line);
    if(!match || !match[1] && counts.length!==1)throw invalid('Use one line per selection, for example 1: 3,1-2 @90.');
    const file=Number(match[1]||1)-1;
    const count=counts[file];
    if(!count)throw invalid('Choose a PDF number from 1 to '+counts.length+'.');
    for(const part of match[2].split(',')){
      const range=/^(\d+)(?:\s*-\s*(\d+))?$/.exec(part.trim());
      if(!range && !/^all$/i.test(part.trim()))throw invalid('Choose pages like 1-3,5 or all.');
      const first=range?Number(range[1]):1,last=range?Number(range[2]||range[1]):count;
      if(first<1 || last<1 || first>count || last>count)throw invalid('PDF '+(file+1)+' has '+count+' pages. Check your selection.');
      if(order.length+Math.abs(first-last)+1>maxPages)throw invalid('Select at most '+maxPages+' output pages.');
      for(let page=first;;page+=first<=last?1:-1){
        order.push({file,index:page-1,turn:Number(match[3]||0)});
        if(page===last)break;
      }
    }
  }
  return order;
}

// Parsing stays off the chat server's event loop. Stop can cancel the whole
// operation before any copy is written, including a malformed PDF parser hang.
export function arrangePages(inputs,spec,signal){
  signal?.throwIfAborted();
  if(!inputs.length || inputs.length>8 || inputs.reduce((sum,data)=>sum+data.length,0)>32*1024**2)
    throw invalid('Choose up to eight PDFs totaling at most 32 MiB.');
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:{inputs,spec},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:384}});
    const timer=setTimeout(()=>finish(invalid('PDF processing timed out. Try fewer pages.')),45000);
    const stop=()=>finish(new DOMException('Stopped','AbortError'));
    let done=false;
    function finish(error,result){
      if(done)return;
      done=true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',stop);
      worker.terminate().catch(()=>{});
      if(error)reject(error);
      else resolve({...result,output:Buffer.from(result.output)});
    }
    signal?.addEventListener('abort',stop,{once:true});
    worker.once('error',()=>finish(invalid('The PDF reader could not process these files.')));
    worker.once('exit',()=>finish(invalid('PDF processing stopped unexpectedly.')));
    worker.once('message',result=>finish(result.error?invalid(result.error):null,result));
  });
}

async function copy(inputs,spec){
  const {PDFDocument,PDFName,degrees}=await import('pdf-lib');
  const documents=[];
  for(const [i,bytes] of inputs.entries()){
    let doc;
    try{
      doc=await PDFDocument.load(bytes,{updateMetadata:false,throwOnInvalidObject:true});
      if(!doc.getPages().length)throw Error();
    }catch{throw invalid('PDF '+(i+1)+' is unreadable or encrypted. Use an unlocked PDF.')}
    if(doc.catalog.has(PDFName.of('Perms')) || doc.catalog.has(PDFName.of('AcroForm')))
      throw invalid('PDF '+(i+1)+' has forms or signatures. Use a flat, unsigned copy.');
    documents.push(doc);
  }
  const order=pagePlan(spec,documents.map(doc=>doc.getPageCount()));
  const result=await PDFDocument.create();
  let removedLinks=false;
  // Copy each source in one pass so shared fonts and images are copied once.
  for(const [file,doc] of documents.entries()){
    const selections=order.filter(item=>item.file===file);
    if(!selections.length)continue;
    for(const {index} of selections){
      const node=doc.getPage(index).node;
      const annotations=node.Annots();
      if(annotations?.size()){
        for(let i=0;i<annotations.size();i++){
          const annotation=annotations.lookup(i);
          if(annotation.get?.(PDFName.of('Subtype'))!==PDFName.of('Link'))
            throw invalid('PDF '+(file+1)+', page '+(index+1)+' has annotations. Use a flat copy to keep them visible.');
        }
        removedLinks=true;
      }
      // A link destination can pull omitted pages into the output package.
      for(const key of ['Annots','AA','PresSteps','PieceInfo','AF'])node.delete(PDFName.of(key));
    }
    const pages=await result.copyPages(doc,selections.map(item=>item.index));
    for(const [i,page] of pages.entries()){
      const item=selections[i];
      item.rotation=((doc.getPage(item.index).getRotation().angle+item.turn)%360+360)%360;
      page.setRotation(degrees(item.rotation));
      item.page=page;
    }
  }
  for(const item of order)result.addPage(item.page);
  const output=await result.save({addDefaultPage:false});
  if(output.length>16*1024**2)throw invalid('The combined PDF exceeds 16 MiB. Select fewer pages.');
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task=getDocument({data:output.slice(),isEvalSupported:false,disableFontFace:true,useSystemFonts:false,stopAtErrors:true});
  try{
    const pdf=await task.promise;
    if(pdf.numPages!==order.length)throw invalid('The saved PDF page count did not match.');
    for(const [i,item] of order.entries()){
      const page=await pdf.getPage(i+1);
      if(page.rotate!==item.rotation)throw invalid('The saved PDF rotation did not match.');
      page.cleanup();
    }
  }finally{await task.destroy()}
  return {output,count:order.length,removedLinks};
}

if(!isMainThread && workerData?.inputs){
  try{
    const result=await copy(workerData.inputs,workerData.spec);
    parentPort.postMessage(result,[result.output.buffer]);
  }catch(error){
    parentPort.postMessage({error:error instanceof HttpError?error.message:'Could not verify the PDF copy. No file was saved.'});
  }
}
