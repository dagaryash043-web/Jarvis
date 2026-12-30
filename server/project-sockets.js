import {setTimeout as delay} from 'node:timers/promises';
import WebSocket from 'ws';
import {HttpError} from './store.js';

const invalid=message=>new HttpError(400,message);

export function socketStep(line) {
  const match=line.match(/^socket\s+(open|sent|received|closed)\s+(\/(?!\/)[^?#\\\s]{0,499})(?:\s+(.+))?$/i);
  const kind=match?.[1].toLowerCase(),value=match?.[3];
  if (!match || kind==='open' && value || kind==='closed' && value && !/^[1-4]\d{3}$/.test(value)) {
    throw invalid('Use “socket open /live”, “socket sent /live ping”, “socket received /live pong” or “socket closed /live 1000”. Omit query strings.');
  }
  return {line,action:'socket',label:kind+' '+match[2],value};
}

// The page remains offline. Only this runner can open a connection, and
// only to the assigned app. No browser profiles or system proxy are used.
export function appSockets({origin,signal,steps,note}) {
  const allowed=origin.replace(/^http:/,'ws:');
  const active=new Set(),opening=new Set(),events=[],matches=new Map(),mismatches=new Map();
  const groups=[[]];
  for (const step of steps) {
    if (step.action==='socket') groups.at(-1).push(step);
    else if (!['response','expect'].includes(step.action)) groups.push([]);
  }
  let group=0,number=0,disposed=false;
  const sources=new Map();
  function record(id,path,kind,message,code) {
    if (disposed || signal.aborted) return;
    const event={id,path,kind};
    if (message!==undefined) {
      event.format=typeof message==='string'?'text':'binary';
      event.bytes=Buffer.byteLength(message);
    }
    if (code!==undefined) event.code=code;
    if (events.length>=80) events.shift();
    events.push(event);
    // Compare payloads while forwarding. Keep only the metadata and the
    // outcome. Traffic during page load cannot satisfy a later click.
    const expected=groups[group]?.[0];
    if (!expected || expected.label!==kind+' '+path) return;
    if (kind==='received' && sources.has(path) && sources.get(path)!==id) {
      if (!mismatches.has(expected)) mismatches.set(expected,'A reply arrived on a different connection.');
      return;
    }
    if (expected.value!==undefined && expected.value!==(kind==='closed'?String(code):message)) {
      mismatches.set(expected,kind==='closed'?'The connection closed with code '+code+'.':
        'A '+event.format+' message ('+event.bytes+' B) arrived but did not match the exact text.');
      return;
    }
    if (kind==='sent') sources.set(path,id);
    groups[group].shift();
    matches.set(expected,event);
  }
  async function expect(step) {
    const deadline=Date.now()+5000;
    while (!matches.has(step)) {
      signal.throwIfAborted();
      if (Date.now()>=deadline) throw invalid('No matching WebSocket event. '+(mismatches.get(step)||'Check the path and event order.'));
      await delay(50,undefined,{signal});
    }
    matches.get(step).checked=true;
  }

  async function connect(route,context) {
    const url=URL.parse(route.url());
    if (!url || url.protocol!=='ws:' || url.origin!==allowed || url.username || url.password || url.hash ||
        !/^\/(?!\/)[^\\\s]{0,499}$/.test(url.pathname)) {
      note('Blocked a WebSocket outside the test app or with an unsupported path.');
      return route.close({code:1008});
    }
    const path=url.pathname,id=++number;
    let socket;
    const failed=()=>{
      if (!disposed && !signal.aborted && active.has(socket)) note('WebSocket failed on '+path+'. Check the server and handshake.');
    };
    try {
      const cookies=await context.cookies(origin+path);
      if (disposed || signal.aborted) return route.close();
      const headers={};
      if (cookies.length) headers.Cookie=cookies.map(item=>item.name+'='+item.value).join('; ');
      socket=new WebSocket(url,route.protocols(),{
        origin,headers,agent:false,followRedirects:false,handshakeTimeout:6000,
        perMessageDeflate:false,maxPayload:8*1024*1024
      });
      active.add(socket);
      route.onMessage(message=>{
        if (disposed || signal.aborted || !active.has(socket) || socket.readyState!==WebSocket.OPEN) return;
        if (Buffer.byteLength(message)+socket.bufferedAmount>8*1024*1024) {
          note('WebSocket output exceeded the 8 MiB buffer on '+path+'.');
          socket.terminate();
          return;
        }
        socket.send(message,error=>{if (error) failed()});
        record(id,path,'sent',message);
      });
      route.onClose((code,reason)=>{
        try {
          if (socket.readyState===WebSocket.OPEN) socket.close(code,reason);
          else if (socket.readyState===WebSocket.CONNECTING) socket.terminate();
        } catch {
          note('Invalid close code or reason on '+path+'.');
          socket.terminate();
        }
      });
      socket.on('error',failed);
      socket.on('message',(data,binary)=>{
        if (disposed || signal.aborted || !active.has(socket)) return;
        const message=binary?data:data.toString('utf8');
        record(id,path,'received',message);
        route.send(message);
      });
      // Await the real handshake before Playwright fires the page's open
      // event. A refused connection must never appear as a successful open.
      await new Promise(resolve=>{
        socket.once('open',()=>{
          record(id,path,'open');
          resolve();
        });
        socket.once('close',(code,reason)=>{
          if (!active.delete(socket) || disposed || signal.aborted) return resolve();
          record(id,path,'closed',undefined,code);
          void route.close({code,reason:reason.toString()}).finally(resolve);
        });
      });
    } catch {
      if (!disposed && !signal.aborted) note('Could not start WebSocket on '+path+'.');
      socket?.terminate();
      await route.close({code:1011});
    }
  }

  function disconnect() {
    for (const socket of active) socket.terminate();
    active.clear();
  }
  function close() {
    disposed=true;
    signal.removeEventListener('abort',close);
    disconnect();
  }
  signal.addEventListener('abort',close,{once:true});
  return {
    attach:context=>context.routeWebSocket('**/*',async route=>{
      const pending=connect(route,context);
      opening.add(pending);
      try {await pending} finally {opening.delete(pending)}
    }),
    begin:()=>{group++;sources.clear()},
    ready:()=>Promise.all([...opening]),
    expect,disconnect,close,events
  };
}
