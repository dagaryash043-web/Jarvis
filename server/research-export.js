import {address} from './research.js';
import {HttpError} from './store.js';

const clean=value=>typeof value==='string'?value.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,' ').trim():'';
const unescapeAnswer=text=>text.replace(/\\([\\*_<>\[\]\x60#~|])/g,'$1');

// Use only saved page reads. A plain search result does not establish
// that Jarvis opened a page, or that a quotation came from that page.
export function researchBrief(message){
  const query=clean(message?.lookup?.query);
  if(!query || query.length>500 || message.role!=='assistant' || message.stopped || message.streaming ||
    !Array.isArray(message.sources) || !message.sources.length || message.sources.length>4 ||
    typeof message.content!=='string' || !message.content.trim() || message.content.length>12000)return null;
  const sources=[];
  for(const entry of message.sources){
    const url=address(entry?.url);
    const date=Date.parse(entry?.readAt);
    if(!url || !Number.isFinite(date) || !Array.isArray(entry.quotes) || entry.quotes.length>5 ||
      entry.quotes.some(q=>!clean(q) || q.length>1000))return null;
    sources.push({title:clean(entry.title).slice(0,500)||new URL(url).hostname,url,
      read:new Date(date).toISOString().slice(0,16).replace('T',' ')+' UTC',quotes:entry.quotes.map(clean)});
  }
  const rows=[{kind:'title',text:query},{kind:'heading',text:'Findings'}];
  for(const line of message.content.split(/\n\s*\n/)){
    const text=clean(line);
    if(!text)continue;
    // Only trailing, unescaped references written by the research formatter
    // are links. Brackets inside a finding are ordinary quoted text.
    const suffix=text.match(/(?: \[\d+\])+$/)?.[0]||'';
    const citations=Array.from(suffix.matchAll(/\[(\d+)\]/g),m=>Number(m[1]));
    if(citations.some(n=>!sources[n-1]?.quotes.length))return null;
    rows.push({kind:citations.length?'body':'note',text:unescapeAnswer(text.slice(0,text.length-suffix.length)),citations});
  }
  rows.push({kind:'heading',text:'Sources and supporting passages'});
  for(const [index,source] of sources.entries()){
    rows.push({kind:'source',text:'['+(index+1)+'] '+source.title,url:source.url},
      {kind:'link',text:source.url,url:source.url},{kind:'note',text:'Read '+source.read});
    for(const quote of source.quotes)rows.push({kind:'quote',text:'“'+quote+'”'});
    if(!source.quotes.length)rows.push({kind:'note',text:'No finding cites this page.'});
  }
  return {rows,sources};
}

export const briefText=brief=>brief.rows.map(row=>row.text+
  (row.citations||[]).map(n=>' ['+n+']').join('')).join('\n\n');

// Body and reference links always come from the server's source records.
// Keep every title, quote and question literal, including HTML and Markdown.
const styles={
  title:[20,'16394A',true],heading:[14,'20625F',true],body:[11,'1F313A'],
  note:[9,'506470'],source:[11,'185D78',true],link:[9,'185D78'],quote:[10,'304854']
};
function parts(row,sources){
  return [{text:row.text,url:row.url},...(row.citations||[]).map(n=>({text:' ['+n+']',url:sources[n-1].url}))];
}

async function word({rows,sources}){
  const {Document,Paragraph,TextRun,ExternalHyperlink,Packer,HeadingLevel}=await import('docx');
  const children=rows.map(row=>{
    const [size,color,bold]=styles[row.kind];
    return new Paragraph({
      heading:row.kind==='title'?HeadingLevel.TITLE:row.kind==='heading'?HeadingLevel.HEADING_1:undefined,
      keepNext:['title','heading','source','link'].includes(row.kind),
      indent:row.kind==='quote'?{left:300}:undefined,
      spacing:{before:row.kind==='heading'?240:row.kind==='source'?160:0,after:100,line:290},
      children:parts(row,sources).map(({text,url})=>{
        const run=new TextRun({text,font:'Calibri',size:size*2,bold,color:url?'185D78':color,underline:url?{}:undefined});
        return url?new ExternalHyperlink({link:url,children:[run]}):run;
      })
    });
  });
  return Packer.toBuffer(new Document({creator:'Jarvis',title:rows[0].text,sections:[{children}]}));
}

async function pdfReport({rows,sources}){
  const {default:PDFDocument}=await import('pdfkit');
  const pdf=new PDFDocument({size:'A4',margin:56,bufferPages:true,info:{Title:rows[0].text,Author:'Jarvis'}});
  const chunks=[];
  const result=new Promise((resolve,reject)=>{
    pdf.on('data',data=>chunks.push(data)).once('end',()=>resolve(Buffer.concat(chunks))).once('error',reject);
  });
  const font=bold=>process.platform==='win32'?(bold?'C:/Windows/Fonts/arialbd.ttf':'C:/Windows/Fonts/arial.ttf'):
    (bold?'Helvetica-Bold':'Helvetica');
  for(const row of rows){
    const [size,color,bold]=styles[row.kind];
    const margin=row.kind==='quote'?76:56;
    const width=pdf.page.width-56-margin;
    const start=row.kind==='heading'?13:row.kind==='source'?8:0;
    const spans=parts(row,sources);
    pdf.font(font(bold)).fontSize(size);
    const height=pdf.heightOfString(spans.map(part=>part.text).join(''),{width,lineGap:3});
    const reserve=row.kind==='heading'?60:row.kind==='source'?38:0;
    if(pdf.y>56 && pdf.y+start+height+reserve>pdf.page.height-56)pdf.addPage();
    pdf.x=margin;
    if(pdf.y>56)pdf.y+=start;
    for(const [index,part] of spans.entries()){
      pdf.fillColor('#'+(part.url?'185D78':color)).text(part.text,{
        width,lineGap:3,continued:index<spans.length-1,link:part.url||null,underline:!!part.url
      });
    }
    pdf.y+=7;
  }
  const {count}=pdf.bufferedPageRange();
  for(let index=0;index<count;index++){
    pdf.switchToPage(index);
    pdf.font(font(false)).fontSize(9).fillColor('#506470')
      .text('Jarvis   /   Research                                      '+(index+1)+' of '+count,
        56,pdf.page.height-37,{lineBreak:false});
  }
  pdf.end();
  return result;
}

export function renderBrief(brief,format){
  if(format==='pdf')return pdfReport(brief);
  if(format==='docx')return word(brief);
  throw new HttpError(400,'Choose PDF or Word for a research report.');
}
