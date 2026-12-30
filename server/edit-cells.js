import {XMLSerializer} from '@xmldom/xmldom';
import {strToU8,zipSync} from 'fflate';
import {HttpError} from './store.js';
import {unpackOffice} from './office-edit.js';
import {columnIndex,workbookParts,xml} from './workbook.js';

const invalid=message=>new HttpError(400,message);
const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const all=(node,name)=>Array.from(node.getElementsByTagNameNS(ns,name));
const serialize=doc=>strToU8(new XMLSerializer().serializeToString(doc));
const make=(doc,name)=>doc.createElementNS(ns,doc.documentElement.prefix?doc.documentElement.prefix+':'+name:name);
const numberPattern=/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

function address(ref){
  const match=/^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref);
  if(!match || +match[2]>1048576 || columnIndex(ref)>16383)throw invalid('Invalid Excel cell reference. Use an address like B2.');
  return {ref,col:columnIndex(ref),row:+match[2]};
}

// Values are literals. Never interpret user or model text as Excel formulas.
export function parseCells(changes){
  if(typeof changes!=='string' || !changes.trim() || changes.length>80000)throw invalid('Supply up to 80,000 characters of cell changes.');
  return changes.trim().split(/\r?\n/).filter(line=>line.trim()).map(line=>{
    const match=/^\s*(?:([^=]{1,65})!)?([A-Z]{1,3}[1-9]\d{0,6})\s*=\s*(.*?)\s*$/i.exec(line);
    if(!match)throw invalid('Enter one change per line, such as Sales!B2 = 42.');
    let sheet=match[1]?.trim(),value=match[3];
    if(sheet?.startsWith("'") && sheet.endsWith("'"))sheet=sheet.slice(1,-1).replaceAll("''","'");
    const cell=address(match[2].toUpperCase());
    if(value.startsWith('"')){
      try{value=JSON.parse(value)}catch{throw invalid('Check the double quotes around the cell text.')}
    }else if(numberPattern.test(value)){
      if(value.replace(/[-.]/g,'').replace(/^0+/,'').length>15 || !Number.isFinite(+value) ||
          (+value===0 && /[1-9]/.test(value)))throw invalid('Excel supports 15 significant digits. Quote longer numbers to keep them as text.');
      value=Number(value);
    }else if(/^(?:true|false)$/i.test(value))value=value.toLowerCase()==='true';
    else if(!value)throw invalid('Use "" to clear a cell.');
    if(typeof value==='string' && (value.length>32767 || !value.isWellFormed() || /[\x00-\x08\x0b-\x1f\ufffe\uffff]/.test(value)))
      throw invalid('Use valid cell text up to 32,767 characters.');
    return {...cell,sheet,value};
  });
}

function bounds(range){
  const [first,last=first]=range.split(':');
  return [address(first),address(last)];
}

function applySheet(doc,updates){
  const [data]=all(doc,'sheetData');
  if(!data || all(doc,'sheetProtection').length)throw invalid('Choose an unprotected worksheet.');
  const rows=new Map(all(data,'row').map(row=>[Number(row.getAttribute('r')),row]));
  const cells=new Map(all(data,'c').map(c=>[c.getAttribute('r'),c]));
  const reserved=[...all(doc,'mergeCell'),...all(data,'f')].map(node=>node.getAttribute('ref')).filter(Boolean).map(bounds);
  const dimension=all(doc,'dimension')[0];
  let extent=dimension && bounds(dimension.getAttribute('ref'));
  for(const {ref,row,col,value} of updates){
    if(reserved.some(([a,b])=>a.row<=row && row<=b.row && a.col<=col && col<=b.col))
      throw invalid(ref+' belongs to a merged or formula range. Choose another cell.');
    let line=rows.get(row);
    if(!line){
      line=make(doc,'row');
      line.setAttribute('r',String(row));
      data.insertBefore(line,Array.from(data.childNodes).find(n=>n.localName==='row' && +n.getAttribute('r')>row)||null);
      rows.set(row,line);
    }
    let cell=cells.get(ref);
    if(!cell){
      cell=make(doc,'c');
      cell.setAttribute('r',ref);
      line.insertBefore(cell,Array.from(line.childNodes).find(n=>n.localName==='extLst' ||
        (n.localName==='c' && columnIndex(n.getAttribute('r'))>col))||null);
      line.removeAttribute('spans');
      cells.set(ref,cell);
      if(extent){
        const [a,b]=extent;
        const corner=(p,op)=>address((op(p.col,col)===col?ref:p.ref).replace(/\d+$/,String(op(p.row,row))));
        extent=[corner(a,Math.min),corner(b,Math.max)];
      }
    }
    if(cell.parentNode!==line || all(cell,'f').length || cell.hasAttribute('cm') || cell.hasAttribute('vm'))
      throw invalid(ref+' is a formula or special cell. Edit an input cell instead.');
    for(const child of [...all(cell,'v'),...all(cell,'is')])cell.removeChild(child);
    cell.removeAttribute('t');
    if(value==='')continue;
    const isText=typeof value==='string',isBool=typeof value==='boolean';
    cell.setAttribute('t',isText?'inlineStr':isBool?'b':'n');
    const element=make(doc,isText?'is':'v');
    if(isText){
      const t=make(doc,'t');
      t.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve');
      t.textContent=value.replace(/_x[0-9a-f]{4}_/gi,token=>'_x005F_'+token.slice(1));
      element.appendChild(t);
    }else element.textContent=String(isBool?Number(value):value);
    cell.insertBefore(element,cell.firstChild);
  }
  if(extent)dimension.setAttribute('ref',extent.map(p=>p.ref).join(':'));
}

function verify(doc,updates){
  const cells=new Map(all(doc,'c').map(c=>[c.getAttribute('r'),c]));
  for(const {ref,value} of updates){
    const c=cells.get(ref);
    const type=c?.getAttribute('t');
    const v=c && all(c,'v')[0]?.textContent;
    const actual=!c?undefined:type==='inlineStr'?all(c,'t')[0]?.textContent.replace(/_x005F_(?=x[0-9a-f]{4}_)/gi,'_'):
      type==='b'?v==='1':type==='n'?Number(v):v??'';
    if(actual!==value)throw invalid('Could not verify '+ref+'. No workbook was saved.');
  }
}

export function editCells(bytes,changes){
  const updates=parseCells(changes);
  try{
    const files=unpackOffice(bytes);
    const {book,tabs}=workbookParts(files);
    // Some producers emit an empty workbookProtection even on new workbooks.
    const locked=all(book,'workbookProtection').some(node=>Array.from(node.attributes).some(attr=>
      /^(?:lockStructure|lockRevision|lockWindows)$/.test(attr.localName)?!['0','false'].includes(attr.value):
        /password|hashValue/i.test(attr.localName)));
    if(!files['[Content_Types].xml'] || book.documentElement.namespaceURI!==ns || locked)
      throw invalid('Use a standard unprotected XLSX workbook.');
    const groups=new Map();
    for(const change of updates){
      const matches=change.sheet?tabs.filter(tab=>tab.name.toLowerCase()===change.sheet.toLowerCase()):tabs;
      if(matches.length!==1)throw invalid('Specify the exact worksheet for '+change.ref+', for example Sales!'+change.ref+'.');
      const [tab]=matches;
      if(tab.state && tab.state!=='visible')throw invalid('Choose a visible worksheet.');
      const group=groups.get(tab.filename) || new Map();
      if(group.has(change.ref))throw invalid('Enter each cell only once. Duplicate '+change.ref+'.');
      group.set(change.ref,change);
      groups.set(tab.filename,group);
    }
    let formulas=0;
    for(const {filename} of tabs){
      const doc=xml(files[filename]);
      const group=groups.get(filename);
      if(group)applySheet(doc,group.values());
      // Dependencies may cross worksheets. A stale cached total must never
      // be reported as a result of the revised inputs.
      const refs=all(doc,'f');
      for(const formula of refs){
        const cell=formula.parentNode;
        for(const v of all(cell,'v'))cell.removeChild(v);
      }
      formulas+=refs.length;
      if(group || refs.length)files[filename]=serialize(doc);
    }
    if(formulas){
      let calc=all(book,'calcPr')[0];
      if(!calc){
        calc=make(book,'calcPr');
        const later=['oleSize','customWorkbookViews','pivotCaches','smartTagPr','smartTagTypes','webPublishing','fileRecoveryPr','webPublishObjects','extLst'];
        book.documentElement.insertBefore(calc,Array.from(book.documentElement.childNodes).find(n=>later.includes(n.localName))||null);
      }
      calc.setAttribute('fullCalcOnLoad','1');
      files['xl/workbook.xml']=serialize(book);
    }
    const output=Buffer.from(zipSync(files,{level:4}));
    const reopened=unpackOffice(output);
    for(const [filename,group] of groups)verify(xml(reopened[filename]),group.values());
    return {output,count:updates.length,formulas};
  }catch(error){
    if(error instanceof HttpError)throw error;
    throw invalid('Unable to edit this workbook. Use a standard, unlocked XLSX file.');
  }
}
