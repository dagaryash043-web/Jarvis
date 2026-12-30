// Fictional data for the isolated UI tour. No Jarvis store, account, hardware probe or model.
import plugins from '../server/plugins.json' with {type:'json'};
import {catalog} from '../server/setup.js';
const GiB = 2 ** 30;
const model = { id:'muse', title:'Muse Glimmer', name:catalog.at(-1).file, size:18010616192, loaded:true, folder:'Demo', sizeLabel:'16.8 GiB' };
const time = '2026-04-16T09:30:00Z';
const person = {id:'editor', name:'Release editor', avatar:'star', description:'Turn a test report into a short release note.', instructions:'Describe verified changes and open questions.'};
function thread(id,title,prompt,text) {
  return {id,title,updatedAt:time,createdAt:time, messages:[
    {id:id+'-1',role:'user',content:prompt,createdAt:time},
    {id:id+'-2',role:'assistant',content:text,createdAt:time}
  ]};
}
const chats=[
  thread('audit','Check the launch budget','Check the launch budget against a $2,000 cap. Which item needs attention?',
    '### Launch budget\n\n| Item | Plan | Actual | Difference |\n| --- | ---: | ---: | ---: |\n| Hosting | $800 | $750 | −$50 |\n| Design | $600 | $600 | $0 |\n| Print | $600 | $810 | +$210 |\n| **Total** | **$2,000** | **$2,160** | **+$160** |\n\n**Print** puts the launch 8% over budget. Reduce that order by $160 to meet the cap.'),
  thread('fix','Review a checkout fix','/work Fix the quantity check. Keep zero valid and add a regression test.',
    '### Checkout validation\n\nThe old check rejected zero as a missing value. The new guard accepts nonnegative integers.\n\n~~~diff\n- if (!quantity) return false;\n+ if (!Number.isInteger(quantity) || quantity < 0) return false;\n~~~\n\n**Test cases**  ·  0 and 2 are valid. Negative numbers, fractions and missing values are rejected.'),
  thread('brief','Prepare a release note','Prepare a short internal update about the checkout change.',
    '### Checkout update\n\nA quantity of zero now clears an order line. Negative and fractional quantities still fail validation.\n\n**Before release**\n\n- Check the cart total after removing the final item.\n- Confirm the change with the mobile team.')
];
const sampleMessage={id:'request',time,name:'Alex',group:'123456@g.us',assigned:true,text:'Could you prepare a release note for the checkout change?'};
const providers=['OpenAI','Anthropic','GitHub Copilot','Gemini'].map((name,popular)=>({name,popular,id:['openai','anthropic','github-copilot','google'][popular],note:'Example provider'}));
export const sample = {
  '/api/web/session':{remote:false},
  '/api/settings':{userName:'Demo',accent:'gold',startWith:'new',activeModel:{type:'gguf',id:model.id}},
  '/api/health':{toolApprovals:true,version:'1.0.0'},
  '/api/usage':{days:[]},
  '/api/folder-history':{states:0,bytes:0},
  '/api/browser-signins':{available:false,sites:[]},
  '/api/voice':{listen:false,folder:'the local speech folder'},
  '/api/chat-permissions':{permissions:[]},
  '/api/gpu':{id:model.id,phase:'ready',gpuLayers:53,devices:['Radeon RX 7900 XTX'],backend:'vulkan',
    contextSize:65536,generation:{contextUsed:3241},vram:{used:19*GiB,total:24*GiB}},
  '/api/models':{models:[]},
  '/api/magma':{ready:false},
  '/api/local-models':{models:[model]},
  '/api/local-models/muse/settings':{answer:{}},
  '/api/plugins':{plugins},
  '/api/accounts':{accounts:[]},
  '/api/model-picker':{favourites:[],recent:[],models:[]},
  '/api/providers':{providers},
  '/api/projects':{projects:[{id:'store',name:'Storefront'},{id:'launch',name:'Spring launch'}]},
  '/api/chats':{chats},
  ...Object.fromEntries(chats.map(c=>['/api/chats/'+c.id,c])),
  '/api/tools':{tools:[]},
  '/api/goal':{active:false},
  '/api/assistants':{assistants:[person],avatars:['star']},
  '/api/assistant-chats':{chats:[]},
  '/api/schedules':{tasks:[{id:'remind',kind:'reminder',repeat:'weekly',zone:'UTC',paused:true,due:Date.parse('2027-04-16T09:30:00Z'),text:'Review the launch checklist with the team'}]},
  '/api/schedules/status':{},
  '/api/agent/tasks':{tasks:[]},
  '/api/agent/memory':{memories:[{id:'tone',type:'preference',text:'Start release notes with the change a customer will notice.',tags:['writing'],createdAt:time,updatedAt:time}],proposals:[],preferences:{}},
  '/api/agent/skills':{skills:[{slug:'release-notes',name:'Release notes',description:'Draft a changelog from verified changes and tests.',body:'Group changes by customer impact.'}],preferences:{}},
  '/api/agent/mcp':{servers:[],tools:[]},
  '/api/agent/gateways':{platforms:[],audit:[]},
  '/api/agent/sandbox':{enabled:false,jobs:[]},
  '/api/agent/devices':{devices:[],audit:[]},
  '/api/agent/setup/models':{hardware:{devices:['Radeon RX 7900 XTX'],ramFree:32*GiB,ram:64*GiB,vram:24*GiB,vramFree:5*GiB,threads:16},
    catalog,recommended:catalog.at(-1).id,installed:[model],runtime:{loaded:[model.id]},jobs:[],magma:{ready:false}},
  '/api/agent/setup/whatsapp':{phase:'online',groups:[{id:sampleMessage.group,name:'Launch team',enabled:true},{id:'654321@g.us',name:'Social club',enabled:false}],messages:[sampleMessage]},
};
