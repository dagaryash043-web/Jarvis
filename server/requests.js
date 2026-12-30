import {researchBrief,briefText} from './research-export.js';
import {HttpError} from './store.js';

// Keep the automatic shortcut narrow. Mixed requests may need real tools.
export function proseRequest(input) {
  const text=input.trim();
  if (text.length>1500 || /\b(?:search|browse|online|latest|today|current|research|sources?|citations?|save|export|files?|document|folder|workspace|project|pdf|docx|txt|markdown file|send|post|schedule|email it|open|run|execute|tools?|screenshot|image|attachment|attached|website|link|url|https?)\b/i.test(text)) return false;
  return /^(?:(?:can|could|would|will) (?:you|u) )?(?:please )?(?:write|tell|compose|draft|invent|generate|create|give)(?: me)? (?:an? |the )?(?:(?:[\d,]+[- ]words?|short|original|funny|brief|little|bedtime|creative|simple|fictional|scary|silly|new) ){0,6}(?:story|poem|haiku|joke|riddle|limerick|fairy tale|dialogue|speech|essay|paragraph|fable|sonnet|nursery rhyme)\b/i.test(text);
}

export function actionRequest(messages) {
  const text = messages.at(-1).content.trim();
  const pdf=(sources,name,pages='all')=>({name:'arrange_pdf',args:{sources,name,pages}});
  const arrange=text.match(/^(?:please )?arrange (?:the )?attached PDFs? as (.+?\.pdf):\s*([\s\S]+)$/i);
  if(arrange)return pdf('@attachments',arrange[1],arrange[2]);
  const merge=text.match(/^(?:please )?(?:merge|combine) (?:(?:the )?attached PDFs|(.+?\.pdf) and (.+?\.pdf)) (?:and save )?as (.+?\.pdf)[.!]?$/i);
  if(merge)return pdf(merge[1]?merge[1]+'\n'+merge[2]:'@attachments',merge[3]);
  const extract=text.match(/^(?:please )?extract pages? ([\d,\s-]+) from ((?:the )?attached PDF|.+?\.pdf) (?:and save )?as (.+?\.pdf)[.!]?$/i);
  if(extract)return pdf(/\.pdf$/i.test(extract[2])?extract[2]:'@attachments',extract[3],extract[1]);
  const cells=text.match(/^(?:please )?set cells in ((?:the )?attached (?:file|workbook)|[^\n]+?\.xlsx) and save as ([^\n]+?\.xlsx):\s*([\s\S]+)$/i);
  if(cells)return {name:'edit_cells',args:{source:cells[1],name:cells[2],changes:cells[3]}};
  const explicit=text.match(/^(?:please )?use (?:the )?(?:run_javascript|javascript|js)(?: tool)? to (?:run|evaluate|execute|test|compute|calculate)(?: exactly)?\s*:?\s+([\s\S]+)$/i);
  if(explicit){
    let code=explicit[1].replace(/\s+and (?:reply|respond|return|show|give)(?: with| me)? (?:only |just )?(?:the )?(?:verified )?(?:result|output|answer)[.!]?$/i,'').trim();
    code=code.replace(/^\x60{3}(?:js|javascript)?\s*\n([\s\S]*?)\n?\x60{3}$/i,'$1').replace(/^\x60([^\x60]+)\x60$/,'$1');
    if(/^(?:[\[\d('"{+!\-]|(?:let|const|var|function|new)\s|[\w$]+[.(])/.test(code))return {name:'run_javascript',args:{code}};
  }
  const script = text.match(/^(?:please )?(?:run|execute|test) (?:javascript|js)\s*:\s*([\s\S]+)$/i);
  if (script) return {name:'run_javascript',args:{code:script[1]}};
  if (/^(?:please )?(?:(?:list|show)(?: me)? (?:all |my |the )?(?:open |running )?(?:windows|apps)|what (?:apps|windows) (?:are|do i have) (?:open|running))[?!.]*$/i.test(text)) {
    return {name:'computer_windows', args:{}};
  }
  if (/^(?:please )?(?:take |capture |grab )?(?:a |my )?screenshot[.?!]*$/i.test(text)) return {name:'computer_screenshot',args:{}};
  if (/^(?:please )?(?:read|transcribe)(?: (?:all )?(?:the )?text (?:on|from))? (?:my|the) screen[.?!]*$/i.test(text)) {
    return {name:'computer_screenshot',args:{read_text:true}};
  }
  if (/^(?:please )?(?:list|show)(?: me)? (?:all |my |the )?(?:workspace |jarvis )?files[.?!]*$/i.test(text)) return {name:'list_files',args:{}};
  const edit = text.match(/^(?:please )?replace "([^"]+)" with "([^"]*)" in ((?:the )?attached (?:file|document|presentation)|.+?\.\w+)(?:,? (?:and )?save (?:it )?as) (.+\.\w+)[.!]?$/i);
  if (edit) return {name:'edit_file',args:{source:edit[3],name:edit[4],find:edit[1],replacement:edit[2]}};
  let match = text.match(/^(?:please )?(?:read|show|open) (?:the )?(?:workspace )?file\s+(.+\.\w+)$/i);
  if (match) return {name:'read_file',args:{name:match[1]}};
  match = text.match(/^(?:please )?(?:save|export|download) (?:that|this|it|(?:your |the )?(?:last |previous )?(?:answer|response|reply)) as (.+\.\w+)$/i);
  if (match) {
    const prior = messages.findLast(m=>m.role==='assistant');
    if (!prior) return {reply:'There is no earlier answer in this chat to save.'};
    // Errors stay out of the saved assistant history. A retry after switching
    // back must still refer to the original answer, not the warning itself.
    if (prior.omitted) throw new HttpError(409,prior.localOnly?
      'The previous answer is a local command result. Copy the text you want to save.':
      'The previous answer is private. Switch back to the original model or copy the text you want to save.');
    if (!prior.content || prior.stopped) throw new HttpError(409,'The previous answer was interrupted. Copy the part you want to save or finish the reply first.');
    const brief=/\.(docx|pdf|txt)$/i.test(match[1]) && researchBrief(prior);
    if(brief)return {name:'create_file',args:{name:match[1],content:briefText(brief)},brief};
    const references=prior.sources?.map((s,index)=>'['+(index+1)+'] '+s.title+' — '+s.url).join('\n');
    return {name:'create_file',args:{name:match[1],content:prior.content+(references?'\n\nSources\n'+references:'')}};
  }
  match = text.match(/^(?:please )?(?:create|write|save|make) (?:a |an )?(?:(?:text |word |excel |pdf )?(?:file|document|spreadsheet) )?(?:(?:called|named) )?([^\\/\n]+\.\w+)(?::\s*|\s+(?:containing|with (?:the )?(?:text|content)|saying)\s+)([\s\S]+)$/i);
  if (match) return {name:'create_file',args:{name:match[1],content:match[2]}};
  return null;
}

export function toolOutput(name,result) {
  if (result.skipped) return 'Step skipped. No action was taken.';
  if (['create_file','edit_file','edit_cells','arrange_pdf'].includes(name)) return result.summary + '.';
  if (name === 'computer_screenshot') {
    if (!result.screenText) return result.summary + '.';
    // Indent OCR output so text from an untrusted window stays literal in Markdown.
    return 'Screen text (OCR)\n\n' + result.screenText.replace(/^/gm, '    ');
  }
  const body = String(result.text);
  const fence = '\x60'.repeat(1 + Math.max(2,...(body.match(/\x60+/g) || []).map(s=>s.length)));
  return result.summary + '\n\n' + fence + '\n' + body + '\n' + fence;
}

export function draftRequest(text) {
  const match = text.match(/^(?:please )?(?:write|build|prepare|create|generate|make|draft)\s+(?:me\s+)?(?:an?\s+)?(?:[\d-]+\s+)?(?:page\s+|slide\s+)?(excel|spreadsheet|xlsx|powerpoint|presentation|slide deck|pptx|word document|docx|pdf|markdown file|text file)\b/i);
  if (!match) return null;
  const type = match[1].toLowerCase();
  const ext = /excel|spreadsheet|xlsx/.test(type) ? 'xlsx' : /powerpoint|presentation|slide deck|pptx/.test(type) ? 'pptx'
    : /docx|word/.test(type) ? 'docx' : type === 'pdf' ? 'pdf' : type === 'text file' ? 'txt' : 'md';
  const filename = text.match(/\b(?:named|called|call it|name it|save (?:it )?as|as)\s+["']?([\p{L}\p{N}_ .()-]{1,96}\.\w+)\b/iu)?.[1];
  const name = filename?.toLowerCase().endsWith('.'+ext) ? filename : 'Jarvis-' + Date.now() + '.' + ext;
  const format = ext === 'xlsx' ? 'Provide tab-separated values with a header row, one row per line. No Markdown tables.'
    : ext === 'pptx' ? 'First line of each slide is its title. Put --- on its own line between slides.'
    : ext === 'txt' ? 'Use plain text.' : 'Use # for the title, ## for headings, and plain text for paragraphs.';
  const research = text.match(/\b(?:using (?:an? )?(?:web search|online sources)|search (?:online|the web) for)\s*[:,-]?\s+([^\n]+)/i);
  const query = research?.[1]?.replace(/^(?:about|for|on)\s+/i, '').replace(/[.?!]+$/, '').trim();
  return {name, query, instructions:'Write the actual file contents only. Jarvis handles saving. No introductions, promises, code fences or download links. ' + format};
}
