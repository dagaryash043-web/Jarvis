import { el, button } from './ui.js';

const reports = new WeakMap();
const pageSize = 8;
const option = (text,value) => el('option',{text,attrs:{value}});
const label = value => value || '(blank)';

function drawChart(canvas, report, rows, view, column, range, exporting=false) {
  const bars=view==='bar';
  const width=1120, height=bars?176+rows.length*72:568;
  canvas.width=width;
  canvas.height=exporting ? height : height-106;
  const ctx=canvas.getContext('2d');
  const accent=getComputedStyle(canvas).getPropertyValue('--accent').trim() || '#E3BC6A';
  ctx.fillStyle='#101010';
  ctx.fillRect(0,0,width,height);
  if (!exporting) ctx.translate(0,-106);
  ctx.textBaseline='middle';
  function text(value,x,y,max,color='#EDEDED',size=23,align='left',weight=500) {
    ctx.font=weight+' '+size+'px "Segoe UI", sans-serif';
    ctx.fillStyle=color;
    ctx.textAlign=align;
    let str=value.slice(0,120).replace(/\s+/g,' ');
    if (ctx.measureText(str).width>max) {
      while(str && ctx.measureText(str+'…').width>max) str=str.slice(0,-1);
      str+='…';
    }
    if (!bars && size===21) {
      ctx.lineWidth=6;
      ctx.strokeStyle='#101010';
      ctx.strokeText(str,x,y);
    }
    ctx.fillText(str,x,y);
  }
  function line(x,y,x2,y2,color,width=2) {
    ctx.strokeStyle=color;
    ctx.lineWidth=width;
    ctx.beginPath();
    ctx.moveTo(x,y); ctx.lineTo(x2,y2);
    ctx.stroke();
  }
  const title=report.headers.length===2?report.title:report.headers[column]+' by column';
  const subtitle=[report.source,report.condition,range].filter(Boolean).join('   ·   ');
  canvas.setAttribute('aria-label',title+'. '+subtitle+'. Values are in the table below.');
  if (exporting) {
    text(title,36,48,1050,'#F2F2F2',34,'left',650);
    text(subtitle,36,94,1050,'#BBBBBB',22);
  }
  const nums=rows.map(row=>row[column]===''?null:Number(row[column]));
  if (nums.every(n=>n===null) || nums.some((n,i)=>n!==null && (!Number.isFinite(n) || (n===0 && rowNonZero(rows[i][column]))))) {
    text('No plottable values on this page',36,174,1050);
    return;
  }
  const magnitude=Math.max(...nums.map(n=>Math.abs(n))) || 1;
  const scaled=nums.map(n=>n/magnitude);
  const lo=Math.min(0,...scaled),hi=Math.max(0,...scaled);
  const span=hi-lo || 1;
  const format=n=>n===null?'—':new Intl.NumberFormat('en-US',{
    maximumSignificantDigits:5,notation:Math.abs(n)>=1e6 || (n && Math.abs(n)<0.001)?'scientific':'standard'
  }).format(n);
  if (bars) {
    const x=n=>298+604*(n-lo)/span;
    line(x(0),132,x(0),height-30,'#7C7C7C');
    rows.forEach(([key],i)=>{
      const y=170+i*72;
      text(label(key),36,y,239);
      const n=nums[i];
      if (n!==null) {
        ctx.fillStyle=n<0?'#ED9A8E':accent;
        ctx.fillRect(x(0),y-17,x(scaled[i])-x(0),34);
      }
      text(format(n),1084,y,165,'#EDEDED',24,'right',600);
    });
  } else {
    const slot=1048/rows.length;
    const x=i=>36+(i+.5)*slot;
    const y=n=>458-278*(n-lo)/span;
    for (const n of [0.25,0.5,0.75,1]) line(36,y(lo+span*n),1084,y(lo+span*n),'#282828');
    line(36,y(0),1084,y(0),'#686868');
    nums.forEach((n,i)=>{
      if (i && n!==null && nums[i-1]!==null) line(x(i-1),y(scaled[i-1]),x(i),y(scaled[i]),accent,5);
    });
    nums.forEach((n,i)=>{
      text(label(rows[i][0]),x(i),523,slot-8,'#C9C9C9',21,'center');
      if (n!==null) {
        ctx.fillStyle=accent;
        ctx.beginPath();ctx.arc(x(i),y(scaled[i]),8,0,Math.PI*2);ctx.fill();
      }
      text(format(n),x(i),y(scaled[i])+(n<0?29:-29),slot-8,'#EDEDED',21,'center',650);
    });
  }
}

function rowNonZero(value) {
  return /[1-9]/.test(value.split(/e/i)[0]);
}

export function analysisCard(report) {
  const {source,title,headers,rows,total,matched,condition,missing}=report;
  const card=el('section',{className:'analysis-card',attrs:{'aria-label':title}});
  const facts=[source,report.join?.rule,report.join?.coverage,matched===total?total+' rows':matched+' of '+total+' rows',condition,
    missing?missing+' blank values excluded':''].filter(Boolean);
  const view=el('select',{attrs:{'aria-label':'Chart type'}},[
    option('Table only','none'),option('Bar chart','bar'),option('Line chart','line')
  ]);
  view.value=report.chart;
  view.hidden=!!report.literal;
  const column=el('select',{attrs:{'aria-label':'Chart measure'}},headers.slice(1).map((h,i)=>option(h,i+1)));
  const pages=el('select',{attrs:{'aria-label':'Result rows'}});
  for (let start=0;start<rows.length;start+=pageSize) {
    pages.append(option('Rows '+(start+1)+'–'+Math.min(rows.length,start+pageSize)+' of '+rows.length,start));
  }
  pages.hidden=rows.length<=pageSize;
  const png=button('save-chart',{label:'Save PNG',title:'Save a chart of the visible rows'});
  const excel=button('export-analysis',{label:'Download Excel',title:'Download all rows in this result'});
  const canvas=el('canvas',{attrs:{role:'img'}});
  const head=el('tr',{},headers.map(text=>el('th',{text,attrs:{scope:'col'}})));
  const body=el('tbody');
  const table=el('table',{attrs:{'aria-label':title}},[el('thead',{},[head]),body]);
  card.append(
    el('div',{className:'analysis-heading'},[el('strong',{text:title}),el('span',{text:facts.join(' · ')})]),
    el('div',{className:'analysis-tools'},[view,column,pages,excel,png]), canvas,
    el('div',{className:'analysis-grid',attrs:{tabindex:'0'}},[table])
  );
  function refresh() {
    const start=Number(pages.value);
    const visible=rows.slice(start,start+pageSize);
    const chart=view.value!=='none';
    column.hidden=!chart || headers.length===2;
    png.hidden=canvas.hidden=!chart;
    const plot=[report,visible,view.value,Number(column.value),pages.hidden?'':pages.selectedOptions[0].text];
    reports.set(card,{report,plot});
    if (chart) drawChart(canvas,...plot);
    if(!rows.length){
      body.replaceChildren(el('tr',{},[el('td',{text:'No rows in this result.',attrs:{colspan:headers.length}})]));
      return;
    }
    body.replaceChildren(...visible.map(row=>el('tr',{},row.map((value,i)=>
      i===0 ? el('th',{text:label(value),attrs:{scope:'row'}}) : el('td',{text:value || '—'})))));
  }
  card.addEventListener('change',refresh);
  refresh();
  return card;
}

function download(blob,name) {
  if (!blob) throw new Error('Could not prepare the download.');
  const href=URL.createObjectURL(blob);
  const link=el('a',{attrs:{href,download:name}});
  link.click();
  setTimeout(()=>URL.revokeObjectURL(href),30000);
}

export async function saveChart(target) {
  const card=target.closest('.analysis-card');
  const canvas=el('canvas',{attrs:{hidden:true}});
  // Draw a standalone chart with its own title, source and active page.
  card.append(canvas);
  try { drawChart(canvas,...reports.get(card).plot,true); }
  finally { canvas.remove(); }
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  download(blob,'Jarvis chart.png');
}

export async function exportAnalysis(target) {
  const {headers,rows,literal}=reports.get(target.closest('.analysis-card')).report;
  target.disabled=true;
  try {
    const response=await fetch('/api/analysis/export',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({headers,rows,literal})
    });
    if (!response.ok) {
      const data=await response.json().catch(()=>({}));
      throw new Error(data.error || 'Could not prepare the Excel file.');
    }
    download(await response.blob(),'Jarvis analysis.xlsx');
  } finally { target.disabled=false; }
}
