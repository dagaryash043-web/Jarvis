import { randomUUID } from 'node:crypto';
import { BrowserTask } from './browser.js';
import { HttpError } from './store.js';
import { siteOf } from './browser-signins.js';

const stale=()=>new HttpError(409,'This page view is no longer current. Use /browse read or reopen the site.');
const usage='Use /browse https://example.com to open a public page. Then try /browse read, /browse new https://example.org, /browse new 2, /browse tab 1, /browse close tab, /browse find text, /browse wait text, /browse down, /browse click 2, /browse fill 1 text, /browse clear 1, /browse check 2, /browse uncheck 2, /browse enter 1, /browse select 3 Label, /browse upload 4 report.pdf, /browse download 5, /browse sign in, /browse back, /browse forward or /browse close.';

export function browserRequest(raw,active=false) {
  const source=raw.trim();
  const explicit=/^\/browse(?:\s|$)/i.test(source);
  const query=source.replace(/^\/browse\b/i,'').trim();
  const step=args=>({name:'browser_action',args});
  const open=query.match(/^(?:(?:please )?(?:open|inspect|browse) )?(https?:\/\/\S+)$/i);
  if (open && (explicit || open[1]!==query)) return step({action:'open',url:open[1]});
  if (!explicit && !active) return null;
  if (explicit) {
    const create=query.match(/^new(?: tab)? (https?:\/\/\S+|#?\d+)$/i);
    if(create)return step({action:'new_tab',...(/^https?:/i.test(create[1])?{url:create[1]}:{control:Number(create[1].replace('#',''))})});
    const tab=query.match(/^(?:switch to )?tab #?(\d+)$/i);
    if(tab)return step({action:'switch_tab',tab:Number(tab[1])});
    if(/^close tab$/i.test(query))return step({action:'close_tab'});
    if(/^tabs$/i.test(query))return step({action:'read'});
  }
  if (!query && explicit) return active?step({action:'read'}):{reply:usage};
  if (/^(?:close (?:the |this )?(?:browser|web ?page)|end browsing)$/i.test(query) ||
      explicit && /^close$/i.test(query)) return {close:true};
  if (/^(?:read|refresh|inspect) (?:the |this )?(?:web ?)?page$/i.test(query) ||
      explicit && /^read$/i.test(query)) return step({action:'read'});
  if (explicit) {
    const file=query.match(/^upload #?(\d+) (.+)$/i);
    if (file) return step({action:'upload',control:Number(file[1]),file:file[2]});
    const save=query.match(/^download #?(\d+)$/i);
    if (save) return step({action:'download',control:Number(save[1])});
    const login=query.match(/^(?:sign|log) ?in(?: (?:to )?(https?:\/\/\S+))?$/i);
    if (login) return step({action:'sign_in',...(login[1] && {url:login[1]})});
  }
  const nav=query.match(explicit?/^(?:go )?(back|forward)$/i:/^go (back|forward)(?: in (?:the )?browser)?$/i);
  if (nav) return step({action:nav[1].toLowerCase()});
  const scroll=query.match(explicit?/^(?:scroll )?(up|down)$/i:/^scroll (up|down)$/i);
  if (scroll) return step({action:'scroll',direction:scroll[1].toLowerCase()});
  const find=query.match(explicit?/^find (.+)$/i:/^find (.+?) on (?:the |this )?(?:web ?)?page$/i);
  if (find) return step({action:'find',text:find[1]});
  const wait=query.match(explicit?/^wait (.+)$/i:/^wait for ["“](.+?)["”] on (?:the |this )?(?:web ?)?page$/i);
  if (wait) return step({action:'wait',text:wait[1]});
  const state=query.match(explicit?/^(check|uncheck|clear) (?:field |control |checkbox |switch |radio )?#?(\d+)$/i:
    /^(check|uncheck|clear) (?:field|control|checkbox|switch|radio) #?(\d+)$/i);
  if(state)return step({action:state[1].toLowerCase(),control:Number(state[2])});
  const click=query.match(/^(click|enter) (?:control |button |link )?#?(\d+)$/i);
  if (click) return step({action:click[1].toLowerCase(),control:Number(click[2])});
  const field=query.match(/^(fill|select) (?:field |control )?#?(\d+) (.+)$/i);
  if (field) return step({action:field[1].toLowerCase(),control:Number(field[2]),text:field[3]});
  return explicit?{reply:usage}:null;
}

// Only the latest snapshot for each chat is kept in memory. Access through
// the model always requires a fresh read in a new turn before interacting.
export class BrowserSessions {
  constructor({create=signal=>new BrowserTask(signal),idleMs=600000,services={}}={}) {
    this.create=()=>Object.assign(create(),services);
    this.services=services;
    this.idleMs=idleMs;
    this.pages=new Map();
    this.revision=0;
  }

  preview(id) {
    for (const entry of this.pages.values()) {
      if (entry.id===id && entry.preview && !entry.busy) {
        return {active:true,...entry.preview,needsRead:entry.changed,expiresAt:entry.expiresAt};
      }
    }
    return {active:false};
  }

  async close(key,entry=this.pages.get(key)) {
    if (!entry || this.pages.get(key)!==entry) return false;
    this.pages.delete(key);
    clearTimeout(entry.timer);
    entry.preview=null;
    await entry.task.close();
    return true;
  }

  async reset() {
    this.revision++;
    await Promise.all([...this.pages.keys()].map(key=>this.close(key)));
  }

  schedule(key,entry) {
    if (this.pages.get(key)!==entry) return;
    clearTimeout(entry.timer);
    entry.expiresAt=Date.now()+this.idleMs;
    entry.timer=setTimeout(()=>void this.close(key,entry),this.idleMs);
    entry.timer.unref();
  }

  turn(key,recipient,signal,expected) {
    const revision=this.revision;
    let entry=this.pages.get(key);
    if (entry && entry.recipient!==recipient) throw stale();
    if (expected!==undefined && (!entry?.id || expected!==entry.id)) throw stale();
    const valid=()=>{
      signal.throwIfAborted();
      if (this.revision!==revision || this.pages.get(key)!==entry) throw stale();
    };
    let touched=false,read=false;
    const abort=()=>{if(entry)void this.close(key,entry)};
    const use=()=>{
      valid();
      if (!entry) {
        entry={recipient,task:this.create(),busy:false};
        this.pages.set(key,entry);
      }
      if (!touched) {
        signal.addEventListener('abort',abort,{once:true});
        touched=true;
      }
      clearTimeout(entry.timer);
    };
    return {
      active:Boolean(entry?.id),
      close:async()=>{valid();return this.close(key,entry)},
      plan:(args,direct)=>{
        valid();
        if (args.action==='sign_in') {
          // Only the owner can start this, never a model or a page.
          if (!direct) throw new HttpError(403,'Only you can start a sign-in. Choose Sign in on the page card.');
          const address=args.url||entry?.task.url;
          if (!address || !URL.canParse(address)) throw new HttpError(400,'Open the website first, or use /browse sign in https://example.com.');
          const site=siteOf(new URL(address).hostname);
          return {requireConfirm:true,display:{action:'sign_in',site,what_happens:'A separate window opens at '+site+'. Sign in there yourself and close the window when you are done. Jarvis does not see what you type. It keeps the session of this site, encrypted for your account on this PC, and uses it when you open the site here.'},run:async()=>{
            await this.services.signIns.signIn(address,signal);
            // Start fresh, so the page loads with the new sign-in.
            if (entry && this.pages.get(key)===entry) await this.close(key,entry);
            const summary='Saved your sign-in for '+site;
            return {summary,text:summary,answer:summary+'. Open it again with `/browse '+new URL(address).origin+'`.'};
          }};
        }
        const opens=args.action==='open'||args.action==='new_tab' && args.url!==undefined && args.control===undefined;
        if (!opens && !entry?.id) throw new HttpError(400,'No page is open in this chat. Use /browse with a public URL.');
        if (!opens && args.action!=='read' && (entry?.changed || !direct && !read)) {
          throw new HttpError(409,'Read the page again before choosing a control.');
        }
        use();
        const display=entry.task.describe(args);
        const id=entry.id;
        return {display,requireConfirm:Boolean(entry.task.mustAsk?.(display)),run:async()=>{
          valid();
          if (entry.id!==id || entry.busy || entry.changed && !opens && display.action!=='read') throw stale();
          entry.busy=true;
          try {
            const result=await entry.task.act(display);
            valid();
            const preview=await entry.task.preview();
            valid();
            entry.id=randomUUID();
            entry.preview=preview;
            entry.changed=false;
            entry.expiresAt=Date.now()+this.idleMs;
            read=true;
            const host=new URL(preview.url).hostname;
            return {...result,answer:result.summary+'.',artifact:{browser:{id:entry.id,host}},...(result.saved && {files:[result.saved]})};
          } catch (error) {
            entry.changed=true;
            throw error;
          } finally {entry.busy=false}
        }};
      },
      release:async()=>{
        if (!touched) return;
        signal.removeEventListener('abort',abort);
        if (!entry.id || signal.aborted) await this.close(key,entry);
        else this.schedule(key,entry);
      }
    };
  }
}
