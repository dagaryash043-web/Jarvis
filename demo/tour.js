import {openDemo} from './browser.js';
import {guide} from './guide.js';

const demo=await openDemo({visible:true});
try{
  console.log('Offline sample · F7 previous · F8 next · F9 script · Close the tab to quit.');
  const closed=demo.page.waitForEvent('close',{timeout:0});
  await guide(demo,{short:process.argv.includes('--short')});
  await closed;
}finally{await demo.browser.close()}
