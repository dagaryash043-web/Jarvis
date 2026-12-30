import {scenes,highlights} from './scenes.js';
import {showScene} from './driver.js';

// Add controls only to the separate demo page. Keep controls usable on modal
// settings screens and the in-app popovers, without granting a desktop bridge.
export async function guide(demo,{short=false}={}){
  const {page}=demo;
  const chapters=short?highlights.map(id=>scenes.find(s=>s.id===id)):scenes;
  let busy=false, index=0;
  async function go(i){
    if(busy||!Number.isInteger(i)||!chapters[i])return;
    busy=true;
    try{
      const scene=chapters[i];
      await showScene(demo,scene);
      index=i;
      console.log('Chapter',i+1,'/',chapters.length,scene.title,'\n'+scene.narration);
      await page.evaluate(({i,titles,narration})=>{
        const bar=document.createElement('section');
        bar.id='tour-controls';
        bar.setAttribute('aria-label','Sample tour controls');
        bar.setAttribute('popover','manual');
        const host=document.querySelector('dialog:modal')||document.body;
        host.append(bar);
        bar.style.cssText='position:fixed;inset:10px 12px auto auto;margin:0;max-width:95vw;background:#161616;color:#f3eee5;border:1px solid #574832;border-radius:12px;padding:7px 9px;font:14px system-ui;box-shadow:0 3px 20px #0005';
        const caption=document.createElement('div');
        caption.textContent=narration;
        caption.hidden=true;
        caption.style.cssText='width:340px;max-width:80vw;white-space:normal;padding:11px;line-height:1.5';
        const label=document.createElement('strong');
        label.textContent='Sample';
        label.style.cssText='margin:0 6px;color:#efc173';
        bar.append(label);
        const control=(kind,title,handler)=>{
          const el=document.createElement(kind);
          el.setAttribute('aria-label',title);
          el.title=title;
          el.style.cssText='background:#282828;color:#fff;border:none;border-radius:6px;padding:5px 7px;margin:0 2px;cursor:pointer;font:13px system-ui;max-width:35vw';
          el.addEventListener(kind==='button'?'click':'change',handler);
          bar.append(el);
          return el;
        };
        const select=control('select','Choose chapter',()=>window.tourChapter(select.selectedIndex));
        titles.forEach((title,n)=>select.add(new Option((n+1)+' · '+title,String(n))));
        select.selectedIndex=i;
        function button(text,title,fn){
          const item=control('button',title,fn);
          item.textContent=text;
        }
        const move=by=>window.tourChapter((i+by+titles.length)%titles.length);
        button('‹','Previous chapter (F7)',()=>move(-1));
        button('Next ›','Next chapter (F8)',()=>move(1));
        button('Script','Toggle narration (F9)',()=>{caption.hidden=!caption.hidden});
        bar.append(caption);
        bar.addEventListener('click',event=>event.stopPropagation());
        document.addEventListener('keydown',event=>{
          if(!['F7','F8','F9'].includes(event.key))return;
          event.preventDefault();
          event.stopImmediatePropagation();
          if(event.repeat)return;
          if(event.key==='F9')caption.hidden=!caption.hidden;
          else move(event.key==='F7'?-1:1);
        },true);
        bar.showPopover();
      },{i,titles:chapters.map(c=>c.title),narration:scene.narration});
    }finally{busy=false}
  }
  await page.exposeBinding('tourChapter',({frame},i)=>{
    if(frame!==page.mainFrame()||busy||!Number.isInteger(i)||!chapters[i])return;
    setImmediate(()=>go(i).catch(error=>{
      if(!page.isClosed())console.error(error.message,'Restart the tour to reset.');
    }));
  });
  await go(index);
}
