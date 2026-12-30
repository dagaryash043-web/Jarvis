import {openDemo} from './browser.js';
import {scenes} from './scenes.js';
import {showScene} from './driver.js';
import {guide} from './guide.js';
import assert from 'node:assert/strict';
const demo=await openDemo();
const {page,blocked,errors}=demo;
try{
  for(const scene of scenes){
    try {
      await showScene(demo,scene);
      console.log('OK',scene.id);
    }catch(error){
      console.error('FAIL',scene.id,error.message.slice(0,280),(await page.innerText('body')).slice(-220));
      process.exitCode=1;
    }
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual([...new Set(blocked)],[]);
  const status=await page.evaluate(async()=>{
    const send=await fetch('/api/agent/setup/whatsapp/send',{method:'POST',body:'{}'});
    const outside=await fetch('https://example.invalid/').then(()=>true,()=>false);
    const unknown=await fetch('/api/secret');
    return [send.status,unknown.status,outside,!!window.jarvisDesktop];
  });
  assert.deepEqual(status,[403,403,false,false]);
  await guide(demo,{short:true});
  const chapters=page.locator('#tour-controls select');
  await page.keyboard.press('F8');
  await page.locator('#tour-controls option:checked').filter({hasText:'Match a model'}).waitFor({state:'attached'});
  await page.keyboard.press('F9');
  await page.locator('#tour-controls div').waitFor();
  await chapters.selectOption('5');
  await page.locator('#tour-controls option:checked').filter({hasText:'Review a request'}).waitFor({state:'attached'});
  await page.getByRole('textbox',{name:'Reviewed task'}).waitFor();
  await page.locator('#tour-controls').waitFor();
  await page.getByRole('button',{name:'Next chapter (F8)'}).click();
  await page.locator('#tour-controls option:checked').filter({hasText:'Build, verify'}).waitFor({state:'attached'});
  assert.deepEqual(errors,[]);
  if(!process.exitCode)console.log('Verified',scenes.length,'scenes, blocked writes, unknown APIs and external content.');
}finally{await demo.browser.close()}
