import {DOMParser,XMLSerializer} from '@xmldom/xmldom';
import {strFromU8,strToU8,unzipSync,zipSync} from 'fflate';
import {HttpError} from './store.js';
import {documentText} from './documents.js';

const invalid=message=>new HttpError(400,message);
const word='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const drawing='http://schemas.openxmlformats.org/drawingml/2006/main';

// The document stays in memory. No member of the package becomes a disk path.
export function unpackOffice(bytes) {
  let expanded=0;
  const seen=new Set();
  return unzipSync(bytes,{filter(entry){
    const key=entry.name.toLowerCase();
    if(!key || key.startsWith('/') || key.includes('\\') || key.split('/').some(part=>['..','__proto__','constructor','prototype'].includes(part)) ||
        seen.has(key) || /^(?:_xmlsignatures\/)|(?:^|\/)vbaproject\.bin$/.test(key))
      throw invalid('Use an unsigned, macro-free Office file with standard package paths.');
    seen.add(key);
    expanded+=entry.originalSize;
    if(seen.size>3000 || expanded>32*1024**2)throw invalid('This Office document is too large to edit.');
    return true;
  }});
}

// Work within uninterrupted runs of one paragraph. Never merge text across
// a field, hyperlink boundary, drawing, line break or tracked change.
function* groups(paragraph,ns){
  let nodes=[];
  for(const run of Array.from(paragraph.childNodes)){
    if(run.nodeType!==1)continue;
    if(run.namespaceURI!==ns || run.localName!=='r'){
      if(nodes.length)yield nodes;
      nodes=[];
      continue;
    }
    for(const child of Array.from(run.childNodes)){
      if(child.nodeType!==1 || (child.namespaceURI===ns && child.localName==='rPr'))continue;
      if(child.namespaceURI===ns && child.localName==='t')nodes.push(child);
      else {
        if(nodes.length)yield nodes;
        nodes=[];
      }
    }
  }
  if(nodes.length)yield nodes;
}

function replaceRuns(nodes,start,find,replacement,ns){
  const end=start+find.length;
  let offset=0;
  for(const node of nodes){
    const value=node.textContent;
    const next=offset+value.length;
    if(offset<end && next>start){
      const prefix=value.slice(0,Math.max(0,start-offset));
      const suffix=value.slice(Math.max(0,end-offset));
      node.textContent=prefix+(offset<=start?replacement:'')+suffix;
      if(ns===word && /^\s|\s$/.test(node.textContent))
        node.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve');
    }
    offset=next;
  }
}

export async function editOffice(name,bytes,find,replacement){
  if(/[\x00-\x1f]/.test(find+replacement) || find===replacement || !replacement.isWellFormed())
    throw invalid('Use different text within a single paragraph, without tabs or line breaks.');
  try {
    const files=unpackOffice(bytes);
    const ns=/\.docx$/i.test(name)?word:drawing;
    const main=ns===word?'word/document.xml':'ppt/presentation.xml';
    if(!files[main] || !files['[Content_Types].xml'])throw invalid('Choose a valid Word document or PowerPoint presentation.');
    const original=await documentText(name,bytes);
    const index=original.indexOf(find);
    if(index<0 || original.indexOf(find,index+1)>=0)throw invalid('The original text must occur exactly once. Include more surrounding words.');
    const expected=original.slice(0,index)+replacement+original.slice(index+find.length);
    for(const [part,source] of Object.entries(files)){
      if(ns===word?part!==main:!/^ppt\/slides\/slide\d+\.xml$/.test(part))continue;
      const xml=strFromU8(source);
      if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw invalid('Unsupported Office XML declaration.');
      const doc=new DOMParser({onError(){throw invalid('Invalid Office XML.')}}).parseFromString(xml,'application/xml');
      for(const paragraph of Array.from(doc.getElementsByTagNameNS(ns,'p'))){
        for(const nodes of groups(paragraph,ns)){
          const start=nodes.map(node=>node.textContent).join('').indexOf(find);
          if(start<0)continue;
          replaceRuns(nodes,start,find,replacement,ns);
          files[part]=strToU8(new XMLSerializer().serializeToString(doc));
          const output=Buffer.from(zipSync(files,{level:4}));
          // XML parsing normalizes CRLF even outside the changed paragraph.
          if(output.length>16*1024**2 || (await documentText(name,output)).replace(/\r\n?/g,'\n')!==expected.replace(/\r\n?/g,'\n'))
            throw invalid('Could not verify the edited document. No copy was saved.');
          return output;
        }
      }
    }
    throw invalid('Choose plain text in one body paragraph or slide text box. Fields and hyperlinks cannot be edited.');
  }catch(error){
    if(error instanceof HttpError)throw error;
    throw invalid('Could not edit this Office file. Use an unlocked DOCX or PPTX.');
  }
}
