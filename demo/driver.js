import assert from 'node:assert/strict';
export async function showScene(demo,scene,{beforeAction,afterLoad}={}){
  const {page,home}=demo;
  await home(scene.id==='browser'?'?browser':'');
  await afterLoad?.();
  for(const step of scene.steps){
    const target=typeof step==='string'?page.locator(step):step.button?
      page.getByRole('button',{name:step.button,exact:true}):page.locator(step.fill);
    await target.waitFor({state:'visible'});
    await target.scrollIntoViewIfNeeded();
    await beforeAction?.(target);
    if(step.fill)await target.fill(step.text);
    else await target.click();
  }
  await page.waitForFunction(text=>document.body.innerText.includes(text),scene.expect,{timeout:3500});
  if(scene.id==='commands')await page.locator('#command-menu').waitFor();
  if(scene.id==='review')await page.getByRole('textbox',{name:'Reviewed task'}).waitFor();
  await page.waitForTimeout(380);
  const text=await page.innerText('body');
  assert.doesNotMatch(text,/\b(?:undefined|NaN|Invalid Date|TypeError|ReferenceError)\b|did not load|unavailable in the tour|Cannot read properties/i);
}
