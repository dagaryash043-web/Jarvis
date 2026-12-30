import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {listModels,testConnection,streamOpenAiChat,streamAnthropicChat,streamResponsesChat,streamCompletion,UpstreamError,LOCAL_DOWN_MESSAGE} from '../server/upstream.js';

// Everything goes to a fake server on this PC. Cloud addresses are only names
// here, so the rules for cloud servers apply without any outside request.
const KEY='sk-test-SECRET-1234567890', OPENAI='https://api.openai.com/v1', CLAUDE='https://api.anthropic.com/v1', ROUTER='https://openrouter.ai/api/v1';
const real=globalThis.fetch;
const user=[{role:'system',content:'Be brief.'},{role:'user',content:'Hello'}];
const tools=['look','write'].map(name=>({type:'function',function:{name,description:name,parameters:{type:'object',properties:{q:{type:'string'}}}}}));
const line=event=>(typeof event==='string'?'data: '+event:(event.type?'event: '+event.type+'\n':'')+'data: '+JSON.stringify(event))+'\n\n';
const chat=(delta,finish=null)=>({choices:[{index:0,delta,finish_reason:finish}]});
const chatText=(text,usage)=>({sse:[chat({content:text}),chat({},'stop'),...(usage?[{choices:[],usage}]:[]),'[DONE]']});
const refuse=(status,error,headers)=>({status,headers,json:{error}});
const claude=(blocks,stop='end_turn',usage={output_tokens:9})=>({sse:[
  {type:'message_start',message:{usage:{input_tokens:10,output_tokens:1,cache_read_input_tokens:100,cache_creation_input_tokens:5}}},{type:'ping'},
  ...blocks.flatMap((events,index)=>[...events.map(event=>({...event,index})),{type:'content_block_stop',index}]),
  {type:'message_delta',delta:{stop_reason:stop},usage},{type:'message_stop'}]});
const said=text=>[{type:'content_block_start',content_block:{type:'text',text:''}},{type:'content_block_delta',delta:{type:'text_delta',text}}];
const thought=[{type:'content_block_start',content_block:{type:'thinking',thinking:'',signature:''}},{type:'content_block_delta',delta:{type:'thinking_delta',thinking:''}},
  {type:'content_block_delta',delta:{type:'signature_delta',signature:'SIG=='}}];
const uses=(id,name,...parts)=>[{type:'content_block_start',content_block:{type:'tool_use',id,name,input:{}}},...parts.map(partial_json=>({type:'content_block_delta',delta:{type:'input_json_delta',partial_json}}))];

// replies: one entry per request, the last one repeats.
async function fake(t,...replies){
  const requests=[];
  const server=http.createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    requests.push({url:req.url,headers:req.headers,body:raw?JSON.parse(raw):null});
    const reply=replies[Math.min(requests.length,replies.length)-1];
    if(reply==='drop')return req.socket.destroy();
    if(reply==='hang')return;
    res.writeHead(reply.status||200,{'Content-Type':reply.sse?'text/event-stream':'application/json',...reply.headers});
    if(!reply.sse)return res.end(reply.text??JSON.stringify(reply.json));
    let bytes=Buffer.from(reply.sse.map(line).join(''));
    if(reply.crlf)bytes=Buffer.from(bytes.toString().replace(/\n/g,'\r\n'));
    if(reply.keep)bytes=bytes.subarray(0,bytes.length-reply.keep);
    const size=reply.size||bytes.length;
    for(let at=0;at<bytes.length;at+=size){
      res.write(bytes.subarray(at,at+size));
      if(reply.size)await new Promise(resolve=>setImmediate(resolve));
    }
    if(reply.open)return;
    if(reply.cut)setTimeout(()=>req.socket.destroy(),20);else res.end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const own='http://127.0.0.1:'+server.address().port;
  t.mock.method(globalThis,'fetch',(url,options)=>real(String(url).replace(/^https:\/\/[^/]+/,own),options));
  t.after(()=>{server.closeAllConnections();server.close()});
  return {requests,own};
}
let count=0;
const fresh=name=>name+'-t'+(++count); // what is learned about one model must not reach another test
const failsWith=async(promise,pattern,more={})=>{
  const error=await promise.then(()=>assert.fail('should fail'),reason=>reason);
  assert.ok(error instanceof UpstreamError,error.stack);
  assert.match(error.message,pattern);
  assert.doesNotMatch(error.message,/SECRET|1234567890/);
  assert.ok(error.message.length<460,error.message);
  for(const [name,value] of Object.entries(more))assert.equal(error[name],value,name);
  return error;
};

test('Claude gets temperature, thinking and effort only where the model takes them',async t=>{
  const {requests}=await fake(t,claude([said('Hi')]));
  const send=async(model,options={})=>{
    await streamAnthropicChat({baseUrl:CLAUDE,token:KEY,model,messages:user,temperature:0.7,maxTokens:2048,...options});
    return requests.at(-1).body;
  };
  for(const model of ['claude-opus-5-6','claude-sonnet-5-6','claude-haiku-5-5','claude-fable-5-2','claude-opus-4-7','claude-opus-4-8']){
    const body=await send(model);
    assert.equal('temperature' in body,false,model);
    assert.equal('thinking' in body||'output_config' in body,false,'nothing is sent without a level');
  }
  assert.equal((await send('claude-sonnet-4-6')).temperature,0.7);
  assert.equal((await send('claude-haiku-4-5-20251001')).temperature,0.7);
  assert.equal((await send('claude-haiku-4-5',{temperature:1.8})).temperature,1);
  assert.equal('temperature' in await send('claude-sonnet-4-6',{info:{temperature:false}}),false);

  const newest=await send('claude-opus-5-6',{effort:'low'});
  assert.deepEqual(newest.output_config,{effort:'low'});
  assert.equal('thinking' in newest,false,'thinks by itself');
  assert.equal(newest.max_tokens,2048+8000);
  const middle=await send('claude-opus-4-8',{effort:'high'});
  assert.deepEqual([middle.thinking,middle.output_config,middle.max_tokens],[{type:'adaptive'},{effort:'high'},34048]);
  assert.equal('temperature' in await send('claude-sonnet-4-6',{effort:'medium'}),false);
  const older=await send('claude-haiku-4-5',{effort:'medium'});
  assert.deepEqual(older.thinking,{type:'enabled',budget_tokens:8192});
  assert.equal(older.max_tokens,2048+8192);
  assert.equal('output_config' in older||'temperature' in older,false);
  assert.equal((await send('claude-haiku-4-5')).max_tokens,2048,'no room is added without thinking');
  assert.equal((await send('claude-opus-5-6',{info:{output:8000}})).max_tokens,8000,'never more than the model can write');
  assert.equal((await send('claude-opus-5-6',{maxTokens:200000})).max_tokens,128000);
  assert.equal(requests[0].headers['x-api-key'],KEY);
  assert.equal(requests[0].headers['anthropic-version'],'2023-06-01');
});

test('Claude keeps the whole system prompt and ends with the user',async t=>{
  const {requests}=await fake(t,claude([said('Hi')]));
  const long='A'.repeat(30000)+'END';
  await streamAnthropicChat({baseUrl:CLAUDE,token:KEY,authType:'bearer',model:'claude-opus-5-6',headers:{'anthropic-beta':'extra-1','X-Title':'Jarvis'},
    messages:[{role:'system',content:long},{role:'system',content:[{type:'text',text:'Second'}]},{role:'user',content:'Q'},{role:'assistant',content:'A'}]});
  assert.equal(requests[0].body.system,long+'\n\nSecond');
  assert.equal(requests[0].body.messages.at(-1).role,'user');
  assert.equal(requests[0].headers.authorization,'Bearer '+KEY);
  assert.equal(requests[0].headers['anthropic-beta'],'oauth-2025-04-20, extra-1');
  assert.equal(requests[0].headers['x-title'],'Jarvis');
});

test('Claude tool loop returns thinking, signatures and order untouched, one step at a time',async t=>{
  const {requests}=await fake(t,
    {...claude([thought,[{type:'content_block_start',content_block:{type:'redacted_thinking',data:'ENC'}}],said('Let me look. '),uses('a','look','{"q":','"é','1"}'),uses('b','write')],'tool_use'),size:5},
    claude([said('Done')],'end_turn',{output_tokens:20,output_tokens_details:{thinking_tokens:7}}));
  const log=[],usage=[],ends=[];
  const text=await streamAnthropicChat({baseUrl:CLAUDE,token:KEY,model:'claude-opus-5-6',messages:user,effort:'high',tools,maxTurns:2,
    onUsage:value=>usage.push(value),onToolEnd:(...args)=>ends.push(args),
    executeTool:async(name,args,id)=>{log.push('start '+name);await new Promise(resolve=>setTimeout(resolve,10));log.push('end '+name);
      if(name==='write')throw Error('private '+KEY);
      return {text:'found '+args.q+' '+id,summary:'ok'}}});
  assert.equal(text,'Let me look. Done');
  assert.deepEqual(log,['start look','end look','start write','end write']);
  assert.deepEqual(ends[0],['look','a','ok','found é1 a']);
  const [first,second]=requests.map(request=>request.body);
  assert.deepEqual(second.messages.slice(0,1),first.messages);
  assert.deepEqual(second.messages[1].content,[{type:'thinking',thinking:'',signature:'SIG=='},{type:'redacted_thinking',data:'ENC'},{type:'text',text:'Let me look. '},
    {type:'tool_use',id:'a',name:'look',input:{q:'é1'}},{type:'tool_use',id:'b',name:'write',input:{}}]);
  assert.deepEqual(second.messages[2].content[0],{type:'tool_result',tool_use_id:'a',content:'found é1 a'});
  assert.equal(second.messages[2].content[1].is_error,true);
  assert.doesNotMatch(JSON.stringify(second),/private|SECRET/);
  // Thinking is only valid behind the same tools and instructions, so the
  // last round forbids tools instead of leaving them out.
  assert.deepEqual([second.system,second.tools],[first.system,first.tools]);
  assert.deepEqual([first.tool_choice,second.tool_choice],[undefined,{type:'none'}]);
  assert.deepEqual(first.cache_control,{type:'ephemeral'});
  assert.deepEqual(first.tools.map(tool=>tool.cache_control),[undefined,{type:'ephemeral'}]);
  assert.deepEqual(usage,[{input:230,output:29,cached:200,reasoning:7,cost:undefined}]);
});

test('Claude never runs steps from a cut answer and explains why it stopped',async t=>{
  const run=(reply,options={})=>fake(t,reply,reply,reply).then(()=>streamAnthropicChat({baseUrl:CLAUDE,token:KEY,model:'claude-opus-5-6',messages:user,tools,
    executeTool:()=>assert.fail('must not run'),...options}));
  await failsWith(run(claude([said('I will'),uses('a','write','{"q":"par')],'max_tokens')),/output limit.*Max tokens/,{code:'limit'});
  await failsWith(run(claude([thought],'max_tokens')),/output limit/,{code:'limit'});
  await failsWith(run(claude([],'refusal')),/Anthropic declined/,{code:'declined'});
  await failsWith(run({sse:claude([said('Half'),uses('a','write','{"q":1}')]).sse.slice(0,-2)}),/connection to Anthropic was lost/,{code:'cut'});
  assert.equal(await run(claude([said('Cut but useful')],'max_tokens')),'Cut but useful');
});

test('An unwanted field is dropped, remembered per server and model, and tried once',async t=>{
  const model=fresh('custom');
  const {requests}=await fake(t,refuse(400,{message:"Unsupported value: 'temperature' does not support 0.7 with this model.",param:'temperature',code:'unsupported_value'}),
    refuse(400,{message:"Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead.",param:'max_tokens',code:'unsupported_parameter'}),
    {status:422,json:{detail:[{type:'extra_forbidden',loc:['body','reasoning_effort'],msg:'Extra inputs are not permitted'}]}},chatText('Fine'));
  const options={baseUrl:'https://one.example/v1',apiKey:KEY,model,messages:user,temperature:0.7,maxTokens:500,effort:'medium'};
  assert.equal(await streamOpenAiChat(options),'Fine');
  assert.equal(requests.length,4);
  assert.deepEqual([requests[0].body.temperature,requests[0].body.max_tokens,requests[0].body.reasoning_effort],[0.7,500,'medium']);
  const good=requests[3].body;
  assert.deepEqual(Object.keys(good).sort(),['max_completion_tokens','messages','model','stream','stream_options']);
  assert.equal(good.max_completion_tokens,500);
  await streamOpenAiChat(options);
  assert.equal(requests.length,5,'no second lesson');
  assert.deepEqual(requests[4].body,good);
  await streamOpenAiChat({...options,model:fresh('custom')});
  assert.equal(requests[5].body.temperature,0.7,'another model starts fresh');
  await streamOpenAiChat({...options,baseUrl:'https://two.example/v1'});
  assert.equal(requests[6].body.temperature,0.7,'another server starts fresh');
});

test('A field that is refused again ends in an error, and other refusals are not retried',async t=>{
  const never=await fake(t,refuse(400,{message:'temperature is not supported'}));
  await failsWith(streamOpenAiChat({baseUrl:'https://one.example/v1',model:fresh('gpt-4o'),messages:user,temperature:1}),/did not accept the request.*temperature is not supported/,{code:'request',upstreamStatus:400});
  assert.equal(never.requests.length,2);
  const other=await fake(t,refuse(400,{message:'messages.0.content: thinking about temperature is empty'}));
  await failsWith(streamAnthropicChat({baseUrl:CLAUDE,token:KEY,model:fresh('claude-sonnet-4-6'),effort:'high',messages:user}),/HTTP 400/);
  assert.equal(other.requests.length,1);
});

test('A bare refusal costs one more try, only when the level was a guess',async t=>{
  const {requests}=await fake(t,refuse(400,'Bad request'),chatText('Fine'));
  const options={baseUrl:'https://one.example/v1',model:fresh('unknown'),messages:user,effort:'high'};
  assert.equal(await streamOpenAiChat(options),'Fine');
  assert.deepEqual(requests.map(request=>request.body.reasoning_effort),['high',undefined]);
  const sure=await fake(t,refuse(400,'Bad request'));
  await failsWith(streamOpenAiChat({...options,model:fresh('known'),info:{reasoning:true}}),/did not accept the request/);
  assert.equal(sure.requests.length,1);
});

test('Claude drops thinking, effort, caching or the extra room when a server names them',async t=>{
  const say=message=>refuse(400,{type:'invalid_request_error',message});
  const {requests}=await fake(t,say('adaptive thinking is not supported on this model'),say("output_config.effort 'high' is not supported"),
    say('cache_control: Extra inputs are not permitted'),claude([said('OK')]));
  const options={baseUrl:'https://claude.example/v1',token:KEY,model:fresh('claude-opus-4-8'),messages:user,effort:'high',maxTokens:2048,tools,executeTool:async()=>''};
  assert.equal(await streamAnthropicChat(options),'OK');
  const last=requests.at(-1).body;
  assert.equal(requests.length,4);
  assert.deepEqual(Object.keys(last).sort(),['max_tokens','messages','model','stream','system','tools']);
  assert.equal(last.max_tokens,2048);
  assert.equal(last.tools[1].cache_control,undefined);
  const small=await fake(t,say('max_tokens: 34048 > 8192, which is the maximum allowed number of output tokens'),claude([said('OK')]));
  await streamAnthropicChat({...options,model:fresh('claude-opus-5-6')});
  assert.deepEqual(small.requests.map(request=>request.body.max_tokens),[34048,2048]);
});

test('OpenAI-style servers get the right limit, level and usage request',async t=>{
  const {requests}=await fake(t,chatText('Hi',{prompt_tokens:50,completion_tokens:30,prompt_tokens_details:{cached_tokens:20},completion_tokens_details:{reasoning_tokens:12},cost:0.004}));
  const usage=[];
  const send=async options=>{await streamOpenAiChat({baseUrl:OPENAI,apiKey:KEY,messages:user,temperature:0.7,maxTokens:1000,onUsage:value=>usage.push(value),...options});return requests.at(-1).body};
  const thinking=await send({model:'gpt-6.2-sol',effort:'medium'});
  assert.equal(thinking.max_completion_tokens,17000);
  assert.equal(thinking.reasoning_effort,'medium');
  assert.equal('max_tokens' in thinking||'temperature' in thinking,false);
  assert.deepEqual(thinking.stream_options,{include_usage:true});
  assert.equal('reasoning_effort' in await send({model:'gpt-6.2-sol'}),false);
  const plain=await send({model:'gpt-4o',effort:'high'});
  assert.deepEqual([plain.temperature,plain.max_completion_tokens,plain.reasoning_effort],[0.7,1000,undefined]);
  const router=await send({baseUrl:ROUTER,model:'anthropic/claude-sonnet-4.5',effort:'low',tools,executeTool:async()=>'',info:{reasoning:true,context:5000}});
  assert.deepEqual([router.reasoning,router.cache_control,'temperature' in router],[{effort:'low'},{type:'ephemeral'},false]);
  assert.ok(router.max_tokens>1000&&router.max_tokens<4500,'fits next to the chat: '+router.max_tokens);
  assert.equal('reasoning_effort' in await send({baseUrl:'https://one.example/v1',model:'any',effort:'high',info:{reasoning:false}}),false);
  assert.deepEqual(usage[0],{input:50,output:30,cached:20,reasoning:12,cost:0.004});
  assert.equal(usage.length,5,'once per reply');
});

test('Chat tool loop joins split calls, keeps signatures and thinking, and never runs broken input',async t=>{
  const {requests}=await fake(t,{size:3,crlf:true,sse:[chat({reasoning_content:'Hm '}),chat({reasoning_content:'ok'}),
    chat({tool_calls:[{index:0,id:'a',type:'function',function:{name:'look',arguments:''},extra_content:{google:{thought_signature:'TS'}}}]}),
    chat({tool_calls:[{index:0,function:{name:'look',arguments:'{"q":"ü'}}]}),chat({tool_calls:[{index:0,function:{arguments:'"}'}}]}),
    chat({tool_calls:[{index:0,id:'b',function:{name:'write',arguments:'{"q":"x'}}]}),chat({},'tool_calls'),'[DONE]']},chatText('Done'));
  const ran=[];
  const text=await streamOpenAiChat({baseUrl:'https://one.example/v1',apiKey:KEY,model:fresh('custom'),messages:user,tools,
    executeTool:async(name,args,id)=>{ran.push([name,args,id]);return 'found'}});
  assert.equal(text,'Done');
  assert.deepEqual(ran,[['look',{q:'ü'},'a']]);
  const [, , reply,first,second]=requests[1].body.messages;
  assert.equal(reply.reasoning_content,'Hm ok');
  assert.deepEqual(reply.tool_calls[0],{id:'a',type:'function',function:{name:'look',arguments:'{"q":"ü"}'},extra_content:{google:{thought_signature:'TS'}}});
  assert.equal(reply.tool_calls[1].id,'b');
  assert.equal(first.content,'found');
  assert.match(second.content,/not a complete JSON object, so nothing ran/);
});

test('OpenRouter thinking parts go back merged, and a server can ask for missing thinking',async t=>{
  const part=(type,rest)=>({type,index:0,...rest});
  const {requests}=await fake(t,{sse:[chat({reasoning:'a',reasoning_details:[part('reasoning.text',{text:'a'})]}),chat({reasoning_details:[part('reasoning.text',{text:'b',signature:'S'})]}),
    chat({reasoning_details:[{type:'reasoning.encrypted',index:1,data:'E'}]}),chat({tool_calls:[{index:0,id:'a',function:{name:'look',arguments:'{}'}}]},'tool_calls'),'[DONE]']},chatText('Done'));
  await streamOpenAiChat({baseUrl:ROUTER,apiKey:KEY,model:fresh('x/y'),messages:user,tools,executeTool:async()=>'r'});
  const reply=requests[1].body.messages[2];
  assert.deepEqual(reply.reasoning_details,[part('reasoning.text',{text:'ab',signature:'S'}),{type:'reasoning.encrypted',index:1,data:'E'}]);
  assert.equal('reasoning' in reply,false);
  const deep=await fake(t,refuse(400,{message:'The `reasoning_content` in the thinking mode must be passed back to the API.'}),chatText('Fine'));
  const history=[...user,{role:'assistant',content:'Earlier'},{role:'user',content:'And?'}];
  assert.equal(await streamOpenAiChat({baseUrl:'https://api.deepseek.com/v1',model:fresh('deepseek'),messages:history,effort:'high',info:{reasoning:true}}),'Fine');
  assert.equal(deep.requests[1].body.messages[2].reasoning_content,'');
  assert.equal(deep.requests[1].body.reasoning_effort,'high');
});

test('Busy and broken servers get two more tries before any text, never after',async t=>{
  const now={'Retry-After':'0'}, options={baseUrl:'https://one.example/v1',apiKey:KEY,messages:user};
  let server=await fake(t,refuse(429,{message:'slow'},now),refuse(503,'busy',now),chatText('Third'));
  assert.equal(await streamOpenAiChat({...options,model:fresh('m')}),'Third');
  server=await fake(t,'drop',{sse:[chat({role:'assistant',content:''})],cut:true},chatText('Back'));
  assert.equal(await streamOpenAiChat({...options,model:fresh('m')}),'Back');
  server=await fake(t,{sse:[{type:'error',error:{type:'overloaded_error',message:'Overloaded'}}]},claude([said('Up again')]));
  assert.equal(await streamAnthropicChat({baseUrl:CLAUDE,token:KEY,model:'claude-opus-5-6',messages:user}),'Up again');
  assert.equal(server.requests.length,2);
  server=await fake(t,refuse(529,{message:'Overloaded'},now));
  await failsWith(streamOpenAiChat({...options,model:fresh('m')}),/has a problem right now.*HTTP 529/,{code:'server',upstreamStatus:529});
  assert.equal(server.requests.length,3);
  const seen=[];
  server=await fake(t,{sse:[chat({content:'Half an '})],cut:true},chatText('must not come'));
  await failsWith(streamOpenAiChat({...options,model:fresh('m'),onDelta:text=>seen.push(text)}),/connection to one\.example was lost/,{code:'cut'});
  assert.deepEqual([seen,server.requests.length],[['Half an '],1]);
  server=await fake(t,{sse:[chat({content:'Half'}),chat({content:' word'},'stop')],keep:30});
  await failsWith(streamOpenAiChat({...options,model:fresh('m')}),/lost before the answer was complete/);
  server=await fake(t,refuse(429,{message:'free limit'},{'Retry-After':'3600'}));
  await failsWith(streamOpenAiChat({...options,model:fresh('m')}),/limiting requests\. Try again in 60 minutes/,{code:'rate'});
  assert.equal(server.requests.length,1,'a long wait is reported, not slept through');
  t.mock.method(globalThis,'fetch',async()=>{
    seen.push('asked');
    return new Response(new ReadableStream({pull(controller){controller.error(Object.assign(new TypeError('terminated'),{cause:{code:'UND_ERR_BODY_TIMEOUT'}}))}}),{headers:{'content-type':'text/event-stream'}});
  });
  await failsWith(streamOpenAiChat({...options,model:fresh('m')}),/stopped answering/,{code:'timeout'});
  assert.equal(seen.filter(entry=>entry==='asked').length,1,'silence is not repeated');
  server=await fake(t,refuse(500,{message:'no'},{'x-should-retry':'false'}));
  await failsWith(streamOpenAiChat({...options,model:fresh('m')}),/HTTP 500/);
  assert.equal(server.requests.length,1);
});

test('Retry-After is honoured, and Stop ends the wait and the stream at once',async t=>{
  let server=await fake(t,refuse(429,{message:'slow'},{'Retry-After':'1'}),chatText('Later'));
  const options={baseUrl:'https://one.example/v1',model:fresh('m'),messages:user};
  let began=Date.now();
  assert.equal(await streamOpenAiChat(options),'Later');
  assert.ok(Date.now()-began>=950);
  for(const [reply,after] of [[refuse(503,'busy',{'Retry-After':'15'}),200],['hang',200],[{sse:[chat({content:'Hi'})],open:true},200]]){
    server=await fake(t,reply);
    const stop=new AbortController();
    began=Date.now();
    setTimeout(()=>stop.abort(),after);
    await assert.rejects(streamOpenAiChat({...options,signal:stop.signal}),error=>error.name==='AbortError');
    assert.ok(Date.now()-began<5000);
    assert.equal(server.requests.length,1);
  }
  await assert.rejects(streamAnthropicChat({baseUrl:CLAUDE,token:KEY,model:'claude-opus-5-6',messages:user,signal:AbortSignal.abort()}),{name:'AbortError'});
});

test('Responses runs tools over several rounds without anything stored at the provider',async t=>{
  const thinking={type:'reasoning',id:'rs_1',summary:[],encrypted_content:'ENC'}, call={type:'function_call',id:'fc_1',call_id:'call_1',name:'look',arguments:'{"q":"a"}',status:'completed'};
  const note={type:'message',id:'msg_1',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'Looking. '}]};
  const done=(output,usage)=>({type:'response.completed',response:{status:'completed',output,usage}});
  const {requests}=await fake(t,{size:9,sse:[{type:'response.created',response:{}},{type:'response.output_item.done',output_index:0,item:thinking},
    {type:'response.output_text.delta',delta:'Looking. '},{type:'response.output_item.done',output_index:2,item:call},{type:'response.output_item.done',output_index:1,item:note},
    done([],{input_tokens:10,output_tokens:5,input_tokens_details:{cached_tokens:4},output_tokens_details:{reasoning_tokens:3}})]},
    {sse:[{type:'response.output_text.delta',delta:'Found.'},done([],{input_tokens:20,output_tokens:6})]});
  const usage=[], picture='data:image/png;base64,AAAA';
  const text=await streamResponsesChat({baseUrl:OPENAI,apiKey:KEY,model:'gpt-6.2-sol',effort:'low',temperature:0.7,maxTokens:1000,tools,onUsage:value=>usage.push(value),
    messages:[...user,{role:'assistant',content:'Hi'},{role:'user',content:[{type:'text',text:'See'},{type:'image_url',image_url:{url:picture}}]}],
    executeTool:async(name,args)=>({text:name+args.q})});
  assert.equal(text,'Looking. Found.');
  const [first,second]=requests.map(request=>request.body);
  assert.equal(requests[0].url,'/v1/responses');
  assert.deepEqual([first.instructions,first.store,first.stream,first.reasoning,first.max_output_tokens,first.include,'temperature' in first],
    ['Be brief.',false,true,{effort:'low'},9000,['reasoning.encrypted_content'],false]);
  assert.deepEqual(first.input.map(item=>item.content[0].type),['input_text','output_text','input_text']);
  assert.equal(first.input[2].content[1].image_url,picture);
  assert.deepEqual([first.tools[0].name,first.tools[0].strict,first.tool_choice],['look',false,'auto']);
  assert.deepEqual(second.input,[...first.input,thinking,note,call,{type:'function_call_output',call_id:'call_1',output:'looka'}]);
  assert.deepEqual(usage,[{input:30,output:11,cached:4,reasoning:3,cost:undefined}]);
});

test('ChatGPT plan tokens follow the preview rules',async t=>{
  const {requests}=await fake(t,{sse:[{type:'response.output_item.done',output_index:0,item:{type:'function_call',call_id:'c',name:'look',namespace:'jarvis',arguments:'{}'}},{type:'response.completed',response:{status:'completed'}}]},
    {sse:[{type:'response.output_text.delta',delta:'Yes'},{type:'response.completed',response:{status:'completed'}}]});
  const options={baseUrl:OPENAI,apiKey:'token-SECRET-1234567890',subscription:true,model:'gpt-6.2-sol',effort:'high',temperature:0.7,maxTokens:1000,messages:user,tools,executeTool:async()=>'ok'};
  assert.equal(await streamResponsesChat(options),'Yes');
  const {body}=requests[0];
  for(const field of ['temperature','top_p','max_output_tokens','metadata','truncation','user','previous_response_id'])assert.equal(field in body,false,field);
  assert.deepEqual([body.store,body.stream,Array.isArray(body.input)],[false,true,true]);
  assert.ok(body.input.every(item=>item.role!=='system'));
  assert.deepEqual([body.tools.length,body.tools[0].type,body.tools[0].name,body.tools[0].tools.map(tool=>tool.name)],[1,'namespace','jarvis',['look','write']]);
  const failed=(status,code)=>fake(t,refuse(status,{code,message:'x'},{'Retry-After':'0'}));
  let server=await failed(429,'subscription_sharing_usage_limit_exceeded');
  await failsWith(streamResponsesChat(options),/ChatGPT plan limit is reached.*chatgpt\.com\/settings\/usage/,{code:'rate'});
  assert.equal(server.requests.length,1);
  await failed(403,'subscription_sharing_user_not_eligible');
  await failsWith(streamResponsesChat(options),/cannot use its plan here/,{code:'forbidden'});
  await failed(401,'subscription_sharing_invalid_user');
  await failsWith(streamResponsesChat(options),/Sign in again/,{code:'key'});
  server=await fake(t,{sse:[{type:'response.failed',response:{status:'failed',error:{code:'subscription_sharing_usage_limit_exceeded',message:'x'}}}]});
  await failsWith(streamResponsesChat(options),/plan limit/);
  assert.equal(server.requests.length,1);
});

test('Responses ends only with a finished answer, and thinking without its text is left out',async t=>{
  const options={baseUrl:OPENAI,apiKey:KEY,model:'gpt-6.2-sol',messages:user,tools,executeTool:()=>assert.fail('must not run')};
  await fake(t,{sse:[{type:'response.output_text.delta',delta:'Half'}]});
  await failsWith(streamResponsesChat(options),/lost/,{code:'cut'});
  await fake(t,{sse:[{type:'response.output_item.done',output_index:0,item:{type:'function_call',call_id:'c',name:'write',arguments:'{"q'}},{type:'response.incomplete',response:{status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}}]});
  await failsWith(streamResponsesChat(options),/output limit/,{code:'limit'});
  let server=await fake(t,{json:{status:'completed',output:[{type:'reasoning',id:'rs',summary:[]},{type:'function_call',id:'fc',call_id:'c',name:'look',arguments:'{}'}]}},
    {json:{status:'completed',output:[{type:'message',content:[{type:'output_text',text:'Plain'}]}]}});
  assert.equal(await streamResponsesChat({...options,executeTool:async()=>'ok'}),'Plain');
  assert.deepEqual(server.requests[1].body.input.slice(1),[{type:'function_call',call_id:'c',name:'look',arguments:'{}'},{type:'function_call_output',call_id:'c',output:'ok'}]);
  server=await fake(t,refuse(400,{message:'Encrypted content is not supported with this model.',param:'include'}),{json:{status:'completed',output_text:'Fine'}});
  assert.equal(await streamResponsesChat({...options,model:fresh('gpt-6'),messages:user}),'Fine');
  assert.equal('include' in server.requests[1].body,false);
});

test('OpenAI models that call tools only through Responses are sent there',async t=>{
  const answer={sse:[{type:'response.output_text.delta',delta:'Via Responses'},{type:'response.completed',response:{status:'completed'}}]};
  let server=await fake(t,answer);
  const options={apiKey:KEY,messages:user,tools,executeTool:async()=>''};
  assert.equal(await streamOpenAiChat({...options,baseUrl:OPENAI,model:'gpt-6-luna'}),'Via Responses');
  assert.equal(server.requests[0].url,'/v1/responses');
  const model=fresh('new'), turns=[];
  server=await fake(t,refuse(400,{message:'Function tools with reasoning_effort are not supported. Please use /v1/responses instead.'}),answer);
  assert.equal(await streamOpenAiChat({...options,baseUrl:'https://one.example/v1',model,effort:'high',onTurn:turn=>turns.push(turn)}),'Via Responses');
  await streamOpenAiChat({...options,baseUrl:'https://one.example/v1',model});
  assert.deepEqual(server.requests.map(request=>request.url),['/v1/chat/completions','/v1/responses','/v1/responses']);
  assert.deepEqual(turns,[1]);
});

test('Errors name the provider and the next step, never the key',async t=>{
  const cases=[
    [401,{message:'Incorrect API key provided: '+KEY},/^OpenAI did not accept the API key\. Check the key in Settings\. \(HTTP 401\)$/,'key'],
    [402,{message:'Insufficient credits for '+KEY},/^OpenAI has no credit left.*Add credit.*\[hidden\].*HTTP 402/,'credit'],
    [429,{message:'You exceeded your current quota',code:'insufficient_quota'},/no credit left/,'credit'],
    [403,{message:'Country not supported. Bearer '+KEY},/^OpenAI does not allow this request.*Country not supported/,'forbidden'],
    [404,{message:'The model does not exist',code:'model_not_found'},/^OpenAI could not find the model "gpt-4o"\. Choose another model/,'model'],
    [400,{message:"This model's maximum context length is 8192 tokens",code:'context_length_exceeded'},/^This chat is too long for gpt-4o\. Start a new chat/,'context'],
    [413,{message:'big'},/too long/,'context'],
    [400,{message:'Bad\n  value sk-proj-abcdef***wxyz'},/^OpenAI did not accept the request\. OpenAI says: Bad value \[hidden\]\. \(HTTP 400\)$/,'request']];
  for(const [status,error,pattern,code] of cases){
    const {requests}=await fake(t,refuse(status,error,{'Retry-After':'0'}));
    await failsWith(streamOpenAiChat({baseUrl:OPENAI,apiKey:KEY,model:'gpt-4o',messages:user}),pattern,{code,upstreamStatus:status});
    assert.equal(requests.length,1);
  }
  await fake(t,{status:502,text:'<html>Bad gateway '+KEY+'</html>',headers:{'Retry-After':'0'}});
  await failsWith(streamOpenAiChat({baseUrl:OPENAI,apiKey:KEY,model:'gpt-4o',messages:user}),/^OpenAI has a problem right now\. Try again in a few minutes or choose another model\. \(HTTP 502\)$/);
  await fake(t,{sse:[chat({content:'x'}),{error:{code:429,message:'key '+KEY}}]});
  await failsWith(streamOpenAiChat({baseUrl:ROUTER,apiKey:KEY,model:'gpt-4o',messages:user}),/OpenRouter is limiting requests/);
  await fake(t,{status:401,json:{type:'error',error:{type:'authentication_error',message:KEY}}});
  await failsWith(streamAnthropicChat({baseUrl:CLAUDE,model:'claude-opus-5-6',token:KEY,messages:user}),/^Anthropic did not accept the API key/);
  await failsWith(streamAnthropicChat({baseUrl:CLAUDE,model:'claude-opus-5-6',token:KEY,authType:'bearer',messages:user}),/Sign in again/);
  await fake(t,{status:401,json:{}});
  await failsWith(streamAnthropicChat({baseUrl:CLAUDE,model:'claude-opus-5-6',messages:user}),/^Anthropic needs an API key\. Add it in Settings/);
  await fake(t,{sse:[{error:'odd '+KEY}]});
  await failsWith(streamOpenAiChat({baseUrl:OPENAI,apiKey:KEY,model:'gpt-4o',messages:user}),/^OpenAI could not finish the answer\. OpenAI says: odd \[hidden\]\.$/);
  // A header value that cannot be sent would otherwise be quoted by Node.
  const broken=KEY+'\nX';
  await failsWith(streamOpenAiChat({baseUrl:OPENAI,apiKey:broken,model:'gpt-4o',messages:user}),/characters that cannot be sent/);
  await failsWith(streamOpenAiChat({baseUrl:OPENAI,headers:{'X-Key':broken},model:'gpt-4o',messages:user}),/characters that cannot be sent/);
  await failsWith(listModels({baseUrl:OPENAI,apiKey:broken}),/characters that cannot be sent/);
  await fake(t,{status:400,json:{error:{message:'Value of X-Key '+'custom-SECRET-1234567890'}}});
  await failsWith(streamOpenAiChat({baseUrl:OPENAI,headers:{'X-Key':'custom-SECRET-1234567890'},model:'gpt-4o',messages:user}),/\[hidden\]/);
  t.mock.method(globalThis,'fetch',async()=>{throw Object.assign(new TypeError('fetch failed '+KEY),{cause:{code:'ENOTFOUND'}})});
  const {ok,error}=await testConnection({baseUrl:OPENAI,apiKey:KEY});
  assert.equal(ok,false);
  assert.match(error,/^Could not reach OpenAI \(ENOTFOUND\)/);
});

test('A long chat gets one try without the room for thinking and is not remembered',async t=>{
  const long=refuse(400,{message:"This endpoint's maximum context length is 40000 tokens"});
  const {requests}=await fake(t,long,chatText('Fits'),long,chatText('Fits'));
  const options={baseUrl:'https://one.example/v1',model:fresh('m'),messages:user,effort:'high',maxTokens:1000,info:{reasoning:true}};
  assert.equal(await streamOpenAiChat(options),'Fits');
  assert.deepEqual(requests.map(request=>request.body.max_tokens),[33000,1000]);
  await streamOpenAiChat(options);
  assert.equal(requests[2].body.max_tokens,33000);
});

test('Model lists of all usual shapes are read, Anthropic page by page',async t=>{
  const shapes=[[{data:[{id:'a',owned_by:'x'},{id:'b',display_name:'Bee'},{id:'a'},{}]},[{id:'a',name:'a',ownedBy:'x'},{id:'b',name:'Bee'}]],
    [['a',{name:'b'}],[{id:'a',name:'a'},{id:'b',name:'b'}]],
    [{models:[{slug:'s',display_name:'Sol',visibility:'list'},{slug:'h',visibility:'hide'}]},[{id:'s',name:'Sol'}]],
    [{data:{m:{name:'Em'}}},[{id:'m',name:'Em'}]],[{data:[]},[]],[null,[]]];
  for(const [json,expected] of shapes){await fake(t,{json});assert.deepEqual(await listModels({baseUrl:'https://one.example/v1',apiKey:KEY}),expected)}
  await fake(t,{json:{data:[{id:'models/gemini-helium'}]}});
  assert.equal((await listModels({baseUrl:'https://generativelanguage.googleapis.com/v1beta/openai'}))[0].id,'gemini-helium');
  const page=(ids,more)=>({json:{data:ids.map(id=>({id,display_name:id.toUpperCase()})),has_more:more,last_id:ids.at(-1)}});
  const {requests}=await fake(t,page(['a','b'],true),page(['c'],true),page(['c'],true));
  assert.deepEqual(await listModels({baseUrl:CLAUDE,apiKey:KEY,protocol:'anthropic',headers:{'X-Extra':'1'}}),[{id:'a',name:'A'},{id:'b',name:'B'},{id:'c',name:'C'}]);
  assert.deepEqual(requests.map(request=>request.url),['/v1/models?limit=1000','/v1/models?limit=1000&after_id=b','/v1/models?limit=1000&after_id=c']);
  assert.deepEqual([requests[0].headers['x-api-key'],requests[0].headers['x-extra'],requests[0].headers.authorization],[KEY,'1',undefined]);
  await fake(t,refuse(401,{message:KEY}));
  await failsWith(listModels({baseUrl:CLAUDE,apiKey:KEY,protocol:'anthropic'}),/did not accept the API key/,{upstreamStatus:401});
  await fake(t,{text:'<html>'});
  await failsWith(listModels({baseUrl:'https://one.example/v1'}),/did not return a model list/);
});

for(const stream of [true,false])test('local tool narration is separated from the final answer, stream='+stream,async t=>{
  const call={id:'read-1',type:'function',function:{name:'look',arguments:'{"q":"stock"}'}};
  const message={content:'Checking stock.',tool_calls:[call]};
  const {requests,own}=await fake(t,
    stream?{sse:[chat({content:message.content}),chat({tool_calls:[call]},'tool_calls'),'[DONE]']}:{json:{choices:[{message,finish_reason:'tool_calls'}]}},
    chatText('FZ81'));
  const deltas=[],progress=[];
  const value=await streamOpenAiChat({baseUrl:own+'/v1',model:'muse',messages:user,tools,
    executeTool:async()=> 'FZ81',onDelta:s=>deltas.push(s),onProgress:s=>progress.push(s)});
  assert.equal(value,'FZ81');
  assert.equal(deltas.join(''),'FZ81');
  assert.deepEqual(progress,['Checking stock.']);
  assert.equal(requests[1].body.messages.at(-2).content,message.content);
});

test('local repeated errors stop and a successful call resets the failure count',async t=>{
  const {own}=await fake(t,{sse:[chat({tool_calls:[{index:0,function:{name:'look',arguments:'{}'}}]},'tool_calls'),'[DONE]']});
  let calls=0;
  await assert.rejects(streamOpenAiChat({baseUrl:own+'/v1',model:'muse',messages:user,tools,
    executeTool:async()=>{if(++calls===3)return 'ok';throw Error('Invalid edit');}}),/three times without progress/);
  assert.equal(calls,6);
});

test('A server on this PC gets the same requests and errors as before',async t=>{
  const {requests,own}=await fake(t,chatText('Hi',{prompt_tokens:1,completion_tokens:2}),{status:400,text:'temperature  is\nnot supported'},{status:503,text:'busy'},
    {sse:[chat({tool_calls:[{index:0,function:{name:'look',arguments:'{"q'}}]}),'[DONE]']},{sse:[chat({content:'No finish mark'})]});
  const options={baseUrl:own+'/v1',model:'gpt-6-luna',messages:user,temperature:0.7,maxTokens:2048,effort:'high',info:{reasoning:true}};
  assert.equal(await streamOpenAiChat(options),'Hi');
  assert.deepEqual(requests[0].body,{model:'gpt-6-luna',messages:user,temperature:0.7,max_tokens:2048,stream:true});
  await assert.rejects(streamOpenAiChat(options),{message:'Model server returned HTTP 400 Bad Request: temperature is not supported'});
  await assert.rejects(streamOpenAiChat(options),{message:'Model server returned HTTP 503 Service Unavailable: busy'});
  assert.equal(requests.length,3,'no retries');
  const ran=[];
  assert.equal(await streamOpenAiChat({...options,tools,executeTool:async(...args)=>{ran.push(args);return ''}}),'No finish mark');
  assert.deepEqual(ran,[],'incomplete local tool input must never trigger an action with fallback defaults');
  assert.match(requests[4].body.messages.at(-1).content,/not a complete JSON object/);
  assert.deepEqual(Object.keys(requests[3].body),['model','messages','temperature','max_tokens','stream','tools','tool_choice']);
  await assert.rejects(streamCompletion({baseUrl:'http://127.0.0.1:9/v1',model:'m',messages:user}),{message:LOCAL_DOWN_MESSAGE});
});
