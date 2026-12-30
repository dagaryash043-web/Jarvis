import { unzipSync, strFromU8 } from 'fflate';
import { DOMParser } from '@xmldom/xmldom';
import { HttpError } from './store.js';
import path from 'node:path';

const invalid = message => new HttpError(400, message);
const tags = (element, name) => Array.from(element.getElementsByTagNameNS('*', name));
const attribute = (node, key) => node.getAttribute(key) || '';
const stringValue = node => tags(node, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join('');

export function xml(bytes) {
  const source = strFromU8(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw invalid('Unsupported XML declaration in workbook.');
  return new DOMParser({ onError(level) {
    if (level !== 'warning') throw invalid('Invalid workbook XML.');
  }}).parseFromString(source, 'application/xml');
}

export function columnIndex(address) {
  const letters = /^([A-Z]{1,3})\d+$/.exec(address)?.[1];
  if (!letters) throw invalid('Invalid workbook cell reference.');
  let n = 0;
  for (const c of letters) n = n * 26 + c.charCodeAt(0) - 64;
  return n - 1;
}

function dateStyles(bytes) {
  if (!bytes) return [];
  const styles = xml(bytes);
  const formats = new Map(tags(styles,'numFmt').map(node=>[attribute(node,'numFmtId'),attribute(node,'formatCode')]));
  const cells = tags(styles,'cellXfs')[0];
  if (!cells) return [];
  return tags(cells,'xf').map(node=>{
    const id=attribute(node,'numFmtId');
    const custom=(formats.get(id)||'').replace(/"[^"]*"|\[[^\]]*\]|\\./g,'');
    return ['14','15','16','17','22'].includes(id) || /[yd]/i.test(custom);
  });
}

function dateString(raw, date1904) {
  const serial = Number(raw);
  if (!raw || !Number.isFinite(serial) || serial < 0 || serial > 2958465 || (!date1904 && Math.floor(serial) === 60)) return raw;
  const base = date1904 ? Date.UTC(1904,0,1) : Date.UTC(1899,11,serial<60 ? 31 : 30);
  const date = new Date(base+Math.round(serial*86400000)).toISOString();
  return date.slice(11) === '00:00:00.000Z' ? date.slice(0,10) : date.replace(/\.000Z$/, '').replace(/Z$/, '');
}

function quote(value) {
  return /["\t\r\n]/.test(value) ? '"' + value.replaceAll('"','""') + '"' : value;
}

export function workbookParts(files) {
  const book = xml(files['xl/workbook.xml']);
  const relations = xml(files['xl/_rels/workbook.xml.rels']);
  const paths = new Map(tags(relations,'Relationship').filter(r=>attribute(r,'TargetMode')!=='External')
    .map(r=>[attribute(r,'Id'),path.posix.resolve('/xl',attribute(r,'Target')).slice(1)]));
  const tabs=tags(book,'sheet').map(tab=>({
    name:attribute(tab,'name'),state:attribute(tab,'state'),
    filename:paths.get(attribute(tab,'r:id') || tab.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id'))
  })).filter(tab=>tab.filename?.startsWith('xl/worksheets/') && files[tab.filename]);
  return {book,tabs};
}

// Keep one copy of the extracted data in the transcript. Sheet offsets refer
// to quoted TSV in document.text and never to paths on the user's computer.
export function workbookText(bytes, onSheets) {
  let expanded = 0;
  const files = unzipSync(bytes, {filter(file) {
    if (!/^xl\/(?:sharedStrings\.xml|styles\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(file.name)) return false;
    expanded += file.originalSize;
    if (expanded > 16 * 1024 ** 2) throw invalid('Workbook expands beyond the size limit.');
    return true;
  }});
  const {book,tabs}=workbookParts(files);
  const strings = files['xl/sharedStrings.xml'] ? tags(xml(files['xl/sharedStrings.xml']),'si').map(stringValue) : [];
  const dates = dateStyles(files['xl/styles.xml']);
  const date1904 = ['1','true'].includes(tags(book,'workbookPr')[0]?.getAttribute('date1904'));
  const sheets = [];
  let text = '';
  for (const {filename,name} of tabs) {
    const sheet = xml(files[filename]);
    const lines = [];
    let length = 0;
    for (const row of tags(sheet,'row')) {
      const cells = [];
      for (const cell of tags(row,'c')) {
        const type = attribute(cell,'t');
        const raw = tags(cell,'v')[0]?.textContent;
        let value = raw ?? '';
        if (type === 'inlineStr') value = stringValue(cell);
        else if (raw === undefined && tags(cell,'f').length) value = '[Formula without a cached value]';
        else if (type === 's' && value) value = strings[Number(value)] ?? '';
        else if (type === 'b') value = value==='1' ? 'TRUE' : 'FALSE';
        else if ((!type || type === 'n') && dates[Number(attribute(cell,'s'))]) value = dateString(value,date1904);
        const index = attribute(cell,'r') ? columnIndex(attribute(cell,'r')) : cells.length;
        if (index >= 512 && !value) continue;
        if (index >= 512) throw invalid('Attach a sheet with at most 512 columns.');
        cells[index] = quote(value);
      }
      if (!cells.some(Boolean)) continue;
      const line=cells.join('\t');
      length+=line.length+1;
      if (text.length+length > 80001) throw invalid('Workbook exceeds 80,000 characters. Attach a smaller section.');
      lines.push(line);
    }
    if (!lines.length) continue;
    text += (text ? '\n\n' : '') + '[Sheet ' + name + ']\n';
    const start = text.length;
    text += lines.join('\n');
    sheets.push({ name, start, end: text.length });
  }
  onSheets?.(sheets);
  return text;
}
