import { unzipSync, strFromU8 } from 'fflate';
import { fileURLToPath } from 'node:url';
import { decodeEntities } from './search.js';
import { HttpError } from './store.js';
import { workbookText } from './workbook.js';
import { recognizeText } from './ocr.js';

const invalid = message => new HttpError(400, message);
const MAX_TEXT = 80000;
const SEARCH_TEXT = 1_000_000;
const MAX_BYTES = 8 * 1024 ** 2;

async function pdfText(bytes, { recognize, signal, onScan, forSearch, onSections }) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const standardFontDataUrl = fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url)).replaceAll('\\','/');
  const task = getDocument({ data: Uint8Array.from(bytes), standardFontDataUrl, isEvalSupported: false, useSystemFonts: false, disableFontFace: true });
  try {
    const pdf = await task.promise;
    const lines = [];
    const missing = [];
    let length = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      signal?.throwIfAborted();
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const text = content.items.map(t => t.str + (t.hasEOL ? '\n' : ' ')).join('').trim();
      lines.push(text);
      if (!text) missing.push(i);
      page.cleanup();
      length += text.length + 1;
      if (length > (forSearch?SEARCH_TEXT:MAX_TEXT) + 1) throw invalid(forSearch?
        'This PDF exceeds 1,000,000 characters. Attach a smaller section.':'The PDF is too long. Use /find or /doc with the attachment.');
    }
    if (recognize && missing.length) {
      const results = await recognize(bytes, { pages: missing, signal });
      missing.forEach((page, index) => { lines[page - 1] = results[index].trim(); });
      if (results.some(text => text.trim())) onScan?.();
      if (!forSearch && lines.some(Boolean)) {
        return lines.map((text, i) => '[Page ' + (i + 1) + ']\n' + (text || '[No readable text]')).join('\n\n');
      }
    }
    if (forSearch) onSections?.('Page',lines,1);
    return lines.join('\n');
  } finally { await task.destroy(); }
}

function officeText(bytes, ext, onSections) {
  const parts = {
    docx: /^word\/document\.xml$/,
    pptx: /^ppt\/slides\/slide\d+\.xml$/
  };
  let size = 0;
  const files = unzipSync(bytes, { filter(file) {
    if (!parts[ext].test(file.name)) return false;
    size += file.originalSize;
    if (size > 16 * 1024 ** 2) throw invalid('Office document expands beyond the size limit.');
    return true;
  } });
  const xmlText = xml => decodeEntities(xml.replace(/<[^>]+>/g, ''));
  const partsText=Object.keys(files).sort((a,b) => a.localeCompare(b, 'en', { numeric: true })).map(key =>
    xmlText(strFromU8(files[key]).replace(/<\/(?:a|w):p>/g, '\n').replace(/<w:tab\s*\/>/g, '\t'))
  );
  if (ext==='pptx') onSections?.('Slide part',partsText,2);
  return partsText.join('\n\n');
}

export async function documentText(name, bytes, options = {}) {
  const ext = name.split('.').at(-1).toLowerCase();
  let text;
  try {
    if (ext === 'pdf') text = await pdfText(bytes, options);
    else if (ext === 'xlsx') text = workbookText(bytes, options.onSheets);
    else if (['docx','pptx'].includes(ext)) text = officeText(bytes, ext, options.onSections);
    else text = new TextDecoder('utf8', { fatal: true }).decode(bytes);
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof HttpError) throw error;
    throw invalid('Cannot read ' + name + '. Attach UTF-8 text, source code, PDF, DOCX, PPTX or XLSX.');
  }
  if (!text.trim() || text.includes('\0')) throw invalid(name + ' has no readable text. Try a clearer scan or a text document.');
  if (text.length > (options.forSearch?SEARCH_TEXT:MAX_TEXT)) throw invalid(name + (options.forSearch?
    ' exceeds 1,000,000 characters. Attach a smaller section.':' exceeds 80,000 characters. Use /find or /doc with the attachment.'));
  return text;
}

// Decide by content, never by file name.
export const imageType = bytes => bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a' ? 'png'
  : bytes.subarray(0,3).toString('hex') === 'ffd8ff' ? 'jpeg' : null;

export async function parseFiles(files = [], images = null, { localText = false, signal, forSearch=false } = {}) {
  if (!Array.isArray(files) || files.length > 8) throw invalid('Attach up to eight files.');
  const recognize = localText && process.platform === 'win32' ? recognizeText : null;
  const docs = [];
  let size = 0, chars = 0;
  for (const file of files) {
    signal?.throwIfAborted();
    if (!file || typeof file.name !== 'string' || !file.name || /[\\/\x00-\x1f]/.test(file.name) ||
        file.name.length > 255 || typeof file.base64 !== 'string') throw invalid('Invalid attachment.');
    const bytes = Buffer.from(file.base64, 'base64');
    size += bytes.length;
    if (size > MAX_BYTES) throw invalid('Attachments must total 8 MiB or less.');
    const mime = imageType(bytes);
    if (mime && images) {
      images.push('data:image/' + mime + ';base64,' + bytes.toString('base64'));
      continue;
    }
    let sheets, sections, scanned = Boolean(mime);
    const onSections=forSearch?(label,parts,separator)=>{
      let offset=0;
      sections={label,starts:parts.map(part=>{
        const start=offset;
        offset+=part.length+separator;
        return start;
      })};
    }:undefined;
    let text;
    if (mime) {
      if (!recognize) throw invalid('Use local Muse on Windows for image text, or choose a model that can see images.');
      [text] = await recognize(bytes, { signal });
      if (!text.trim()) throw invalid('No text found in ' + file.name + '. Try a clearer scan. To ask what a picture shows, choose a model that can see images, or an image helper under Settings > Cloud models.');
    } else {
      text = await documentText(file.name, bytes, { recognize, signal, forSearch,onSections,onSheets: items => { sheets = items; }, onScan: () => { scanned = true; } });
    }
    chars += text.length;
    if (chars > (forSearch?SEARCH_TEXT:MAX_TEXT)) throw invalid(forSearch?
      'Attachments must total 1,000,000 characters or less.':'Attachments exceed 80,000 characters. Try /find or /doc.');
    docs.push({ name: file.name, text, ...(sections && {sections}), ...(sheets && { sheets }), ...(scanned && { ocr: true }) });
  }
  return docs;
}

export async function renderFile(name, content) {
  const ext = name.split('.').at(-1).toLowerCase();
  const lines = content.split(/\r?\n/);
  if (ext === 'docx') {
    const { Document, Packer, Paragraph, HeadingLevel } = await import('docx');
    const children = lines.map(line => new Paragraph({
      text: line.replace(/^#{1,2} /, ''),
      heading: line.startsWith('# ') ? HeadingLevel.TITLE : line.startsWith('## ') ? HeadingLevel.HEADING_1 : undefined,
      spacing: { after: 120 }
    }));
    return Packer.toBuffer(new Document({ sections: [{ children }] }));
  }
  if (ext === 'pdf') {
    const { default: PDFDocument } = await import('pdfkit');
    const pdf = new PDFDocument({ margin: 56, size: 'A4' });
    const chunks = [];
    const finished = new Promise((resolve, reject) => {
      pdf.on('data', chunk => chunks.push(chunk)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
    });
    if (process.platform === 'win32') pdf.font('C:/Windows/Fonts/arial.ttf');
    for (const line of lines) {
      const heading = /^#{1,2} /.test(line);
      pdf.fillColor(heading ? '#234257' : '#202830').fontSize(heading ? 19 : 11)
        .text(line.replace(/^#{1,2} /, '') || ' ', { lineGap: 3, paragraphGap: 5 });
    }
    pdf.end();
    return finished;
  }
  if (ext === 'xlsx') {
    const { default: writeExcel } = await import('write-excel-file/node');
    const data = lines.map((line,i) => line.split('\t').map(value =>
      i === 0 ? { value, fontWeight: 'bold', backgroundColor: '#20435B', color: '#FFFFFF' }
        : /^-?(0|[1-9]\d{0,12})(\.\d+)?$/.test(value) ? Number(value) : value
    ));
    const count = data.reduce((n,row) => Math.max(n,row.length),0);
    if (count > 512) throw invalid('Use up to 512 columns.');
    return writeExcel(data, { columns: Array.from({length: count}, () => ({width: 24})), stickyRowsCount: 1 }).toBuffer();
  }
  if (ext === 'pptx') {
    const { default: Presentation } = await import('pptxgenjs');
    const deck = new Presentation();
    deck.layout = 'LAYOUT_WIDE';
    const sections = content.split(/^---\s*$/m);
    if (sections.length > 100) throw invalid('Use up to 100 slides.');
    for (const section of sections) {
      const [title,...body] = section.trim().split(/\r?\n/);
      const slide = deck.addSlide();
      slide.background = { color: 'F5F7FA' };
      slide.addText(title.replace(/^#+ /,''), { x:0.8,y:0.6,w:11.7,h:1.2,fontSize:34,bold:true,color:'16364A',fit:'shrink' });
      slide.addText(body.join('\n'), { x:0.8,y:2,w:11.7,h:4.6,fontSize:22,color:'243E51',valign:'top',paraSpaceAfter:12,fit:'shrink' });
    }
    return deck.write({outputType:'nodebuffer'});
  }
  return Buffer.from(content,'utf8');
}
