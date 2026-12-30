// The rematch set: 20 different tasks, one run each. Written and locked while
// the first Hermes v1.1.0 run was still going, before Jarvis was changed for
// it. Not for tuning either agent. Every check follows from a sentence in the
// task or its documents. All data is fictional.
import fs from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {pack,head,jsonCase,hidden,RULES} from './hard-cases.js';

const random=seed=>n=>{seed=(seed+0x6D2B79F5)|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)%n};
const text=([s])=>s.replace(/^\n/,'');
const raw=strings=>text(strings.raw);
const json=value=>JSON.stringify(value,null,2)+'\n';
const two=n=>String(n).padStart(2,'0');
const day=(date,add)=>new Date(Date.parse(date+'T00:00Z')+add*864e5).toISOString().slice(0,10);
const clock=m=>two(Math.floor(m/60))+':'+two(m%60);
const cents=x=>Math.sign(x)*Math.round(Math.abs(x)*100+1e-7)/100;
// Keep rounding out of the way: no value may sit next to a tie.
const clear=(x,digits=2)=>{const f=Math.abs(x)*10**digits%1;if(Math.abs(f-.5)<.002)throw Error('Too close to a rounding tie: '+x);return x};
const SCRIPTS=' Work only inside this project folder and leave the existing files unchanged. For calculations you may create JavaScript files in a folder named scratch and run one with a command like: node scratch/check.mjs. Scripts can read the project and print results but cannot write files, so save the answer with your file tools. No other commands are available.';
const code=(id,ask,files,tests,solution)=>({id,kind:'code',files:{'package.json':pack,...files},ask:ask+RULES,grade:hidden(head+tests),solution});
const data=(id,ask,files,output,answer)=>({id,kind:'files',scripts:true,files,outputs:[output],ask:ask+SCRIPTS,grade:jsonCase(output,answer),solution:{[output]:json(answer)}});

// ---------------------------------------------------------------- code tasks
const csv=code('csv-reader','Implement parse in src/csv.js so that it follows every rule in docs/csv.md. The visible tests cover only a few rules. Finish with a passing npm test run.',{
  'docs/csv.md':raw`
# Reading CSV

parse(text) in src/csv.js returns an array of objects.

1. The first record holds the column names. Every later record becomes an object from column name to text. Values always stay text.
2. Commas separate fields. A record ends with \n or \r\n. The last record may lack the line ending.
3. A field that starts with " is quoted and runs to its closing ". Inside it, "" stands for one ", and commas and line breaks belong to the field. Line breaks inside a field are kept as written.
4. Spaces are always kept. A " inside a field that does not start with one is ordinary text.
5. Lines without any characters between records are skipped.
6. When there is no record at all, the result is an empty array.
7. When a record has another number of fields than the first one, throw Error("Line N: expected M fields, found K").
8. When a quoted field has no closing ", throw Error("Line N: unclosed quote").
9. When something other than a comma, a line ending or the end of the text follows a closing ", throw Error("Line N: text after quote").
10. N is the line on which the faulty record starts. Count every line of the text from 1, including skipped lines and line breaks inside quoted fields. Only the first problem in the text is thrown.
`,
  'src/csv.js':raw`
// Handles plain files only.
export function parse(text) {
  const [names, ...rows] = text.split('\n').map(line => line.split(','));
  return rows.map(row => Object.fromEntries(names.map((name, i) => [name, row[i]])));
}
`,
  'test/csv.test.js':head+raw`
import {parse} from '../src/csv.js';
test('plain',()=>assert.deepEqual(parse('a,b\n1,2'),[{a:'1',b:'2'}]));
test('quoted comma',()=>assert.deepEqual(parse('a,b\n"1,5",2\n'),[{a:'1,5',b:'2'}]));
`},raw`
import {parse} from '../src/csv.js';
const bad=(text,message)=>assert.throws(()=>parse(text),error=>error.message===message);
test('line endings',()=>{assert.deepEqual(parse('a,b\r\n1,2\r\n3,4'),[{a:'1',b:'2'},{a:'3',b:'4'}]);assert.deepEqual(parse('a\n1\n'),[{a:'1'}])});
test('double quotes',()=>assert.deepEqual(parse('a,b\n"say ""hi""",""\n'),[{a:'say "hi"',b:''}]));
test('line breaks in a field',()=>assert.deepEqual(parse('a,b\n"x\ny","p\r\nq"\n'),[{a:'x\ny',b:'p\r\nq'}]));
test('spaces and inner quotes stay',()=>assert.deepEqual(parse('a,b\n x , y"z" \n'),[{a:' x ',b:' y"z" '}]));
test('empty fields and lines',()=>assert.deepEqual(parse('\na,b\n\n,\r\n\r\n1,\n'),[{a:'',b:''},{a:'1',b:''}]));
test('no records',()=>{assert.deepEqual(parse(''),[]);assert.deepEqual(parse('\n\r\n'),[]);assert.deepEqual(parse('a,b\n'),[])});
test('field count',()=>{bad('a,b\n1\n','Line 2: expected 2 fields, found 1');bad('a,b\n1,2,3','Line 2: expected 2 fields, found 3')});
test('line numbers',()=>{bad('a,b\n\n"x\ny",2\n\n1,2,3\n','Line 6: expected 2 fields, found 3');bad('a,b\n1,2\n"x\n\n,3','Line 3: unclosed quote')});
test('text after a quote',()=>{bad('a,b\n"1"x,2','Line 2: text after quote');bad('a,b\n"1" ,2\n1','Line 2: text after quote')});
`,{'src/csv.js':raw`
export function parse(text) {
  const records = [];
  let at = 0, line = 1;
  const ends = () => at >= text.length || text[at] === '\n' || text.startsWith('\r\n', at);
  while (at < text.length) {
    if (ends()) { at += text[at] === '\n' ? 1 : 2; line++; continue; }
    const start = line, fields = [];
    for (;;) {
      let value = '';
      if (text[at] === '"') {
        at++;
        for (;;) {
          if (at >= text.length) throw new Error('Line ' + start + ': unclosed quote');
          if (text[at] === '"') {
            if (text[at + 1] !== '"') { at++; break; }
            at++;
          }
          if (text[at] === '\n') line++;
          value += text[at++];
        }
        if (!ends() && text[at] !== ',') throw new Error('Line ' + start + ': text after quote');
      } else while (!ends() && text[at] !== ',') value += text[at++];
      fields.push(value);
      if (text[at] !== ',') break;
      at++;
    }
    if (at < text.length) { at += text[at] === '\n' ? 1 : 2; line++; }
    if (records.length && fields.length !== records[0].length) throw new Error('Line ' + start + ': expected ' + records[0].length + ' fields, found ' + fields.length);
    records.push(fields);
  }
  const [names, ...rows] = records;
  return rows.map(row => Object.fromEntries(names.map((name, i) => [name, row[i]])));
}
`});

const limiter=code('rate-limiter','Implement the class Limiter in src/limiter.js as described in docs/limiter.md. The visible tests cover only a few rules. Finish with a passing npm test run.',{
  'docs/limiter.md':raw`
# Limiter

new Limiter({ limit, windowMs, now }) allows at most "limit" requests per key in any period of windowMs milliseconds. now is a function that returns the current time in milliseconds. It defaults to Date.now.

1. The constructor throws a RangeError unless limit is a whole number of at least 1 and windowMs is a number above 0.
2. An allowed request counts from its own time t until just before t + windowMs. At t + windowMs it no longer counts.
3. take(key) asks for one request. takeMany(key, n) asks for n requests at once. Either all n are allowed or none. Refused requests do not count.
4. takeMany throws a RangeError unless n is a whole number of at least 1.
5. Both return { allowed, remaining, retryAfterMs }. remaining is how many further requests for this key would be allowed right after the call, whether or not the call itself was allowed.
6. retryAfterMs is 0 when the call was allowed. Otherwise it is the time until the same call would be allowed if nothing else happens. When n is larger than limit it is Infinity.
7. Keys do not affect each other.
8. reset(key) forgets one key. reset() without a key forgets all keys.
9. size() returns the number of keys that have at least one request that still counts.
`,
  'src/limiter.js':raw`
export class Limiter {
  constructor({ limit, windowMs, now = Date.now }) {
    Object.assign(this, { limit, windowMs, now });
  }
}
`,
  'test/limiter.test.js':head+raw`
import {Limiter} from '../src/limiter.js';
test('counts down',()=>{const l=new Limiter({limit:2,windowMs:100,now:()=>0});assert.deepEqual(l.take('a'),{allowed:true,remaining:1,retryAfterMs:0});assert.equal(l.take('a').remaining,0);assert.equal(l.take('a').allowed,false)});
`},raw`
import {Limiter} from '../src/limiter.js';
const make=(limit,windowMs)=>{const c={t:0};c.l=new Limiter({limit,windowMs,now:()=>c.t});return c};
test('bad settings',()=>{for(const o of [{limit:0,windowMs:5},{limit:1.5,windowMs:5},{limit:'2',windowMs:5},{limit:1,windowMs:0},{limit:1,windowMs:'5'},{limit:1}])assert.throws(()=>new Limiter(o),RangeError)});
test('the window slides',()=>{const c=make(2,100);c.l.take('a');c.t=60;c.l.take('a');c.t=99;assert.deepEqual(c.l.take('a'),{allowed:false,remaining:0,retryAfterMs:1});c.t=100;assert.deepEqual(c.l.take('a'),{allowed:true,remaining:0,retryAfterMs:0});assert.deepEqual(c.l.take('a'),{allowed:false,remaining:0,retryAfterMs:60})});
test('refused requests do not count',()=>{const c=make(1,100);c.l.take('a');c.t=50;c.l.take('a');c.l.take('a');c.t=100;assert.equal(c.l.take('a').allowed,true)});
test('several at once',()=>{const c=make(5,100);assert.deepEqual(c.l.takeMany('a',2),{allowed:true,remaining:3,retryAfterMs:0});c.t=10;c.l.take('a');c.t=20;assert.deepEqual(c.l.takeMany('a',4),{allowed:false,remaining:2,retryAfterMs:80});assert.deepEqual(c.l.takeMany('a',5),{allowed:false,remaining:2,retryAfterMs:90});assert.equal(c.l.takeMany('a',2).remaining,0)});
test('more than the limit',()=>{const c=make(3,100);c.l.take('a');assert.deepEqual(c.l.takeMany('a',4),{allowed:false,remaining:2,retryAfterMs:Infinity})});
test('bad amounts',()=>{const c=make(3,100);for(const n of [0,-1,1.5,'1',undefined])assert.throws(()=>c.l.takeMany('a',n),RangeError)});
test('keys and reset',()=>{const c=make(1,100);c.l.take('a');assert.equal(c.l.take('b').allowed,true);c.l.reset('a');assert.equal(c.l.take('a').allowed,true);assert.equal(c.l.take('b').allowed,false);c.l.reset();assert.equal(c.l.take('b').allowed,true)});
test('size counts live keys',()=>{const c=make(2,100);c.l.take('a');c.t=50;c.l.take('b');assert.equal(c.l.size(),2);c.t=100;assert.equal(c.l.size(),1);c.t=150;assert.equal(c.l.size(),0)});
`,{'src/limiter.js':raw`
export class Limiter {
  constructor({ limit, windowMs, now = Date.now }) {
    if (!Number.isInteger(limit) || limit < 1 || typeof windowMs !== 'number' || !(windowMs > 0)) throw new RangeError('Invalid limits');
    Object.assign(this, { limit, windowMs, now, times: new Map() });
  }
  live(key, at) { return (this.times.get(key) || []).filter(t => t + this.windowMs > at); }
  take(key) { return this.takeMany(key, 1); }
  takeMany(key, n) {
    if (!Number.isInteger(n) || n < 1) throw new RangeError('Invalid amount');
    const at = this.now(), list = this.live(key, at), free = this.limit - list.length;
    if (n > free) return { allowed: false, remaining: free, retryAfterMs: n > this.limit ? Infinity : list[n - free - 1] + this.windowMs - at };
    this.times.set(key, [...list, ...Array(n).fill(at)]);
    return { allowed: true, remaining: free - n, retryAfterMs: 0 };
  }
  reset(...keys) { if (keys.length) this.times.delete(keys[0]); else this.times.clear(); }
  size() { const at = this.now(); return [...this.times.keys()].filter(key => this.live(key, at).length).length; }
}
`});

const bookingIndex="export * from './time.js';\nexport * from './rooms.js';\nexport * from './bookings.js';\nexport * from './report.js';\n";
const booking=code('booking-issues','Fix every problem reported in docs/issues.md. The code is in src. Keep everything that the reports do not mention as it is. Finish with a passing npm test run.',{
  'docs/issues.md':raw`
# Open issues

Times are minutes since midnight. A booking is { id, room, people, start, end }.

1. formatTime(545) returns "9:5". It must return "09:05". Hours and minutes always have two digits.
2. A booking that starts exactly when another one in the same room ends is refused. It must be accepted.
3. book adds the booking to the list it was given. It must leave that list unchanged and return a new list.
4. roomFor picks the first room that is large enough. It must pick the smallest one that is large enough. Of equally small rooms it takes the one that comes first in the list. It still returns null when no room fits.
5. cancel ignores an id that is not in the list. It must throw Error("Unknown booking: ID") with the id in place of ID.
6. freeSlots misses the free time after the last booking, and gives wrong slots when the bookings are not in order of time. Slots without any length must not be listed.
7. hoursByRoom rounds every booking. It must add up the minutes of a room first and round only the total hours to two decimals.
`,
  'src/index.js':bookingIndex,
  'src/time.js':raw`
export function parseTime(text) {
  const [hours, minutes] = text.split(':').map(Number);
  return hours * 60 + minutes;
}

export function formatTime(value) {
  return Math.floor(value / 60) + ':' + value % 60;
}
`,
  'src/rooms.js':raw`
export function roomFor(rooms, people) {
  return rooms.find(room => room.seats >= people) || null;
}
`,
  'src/bookings.js':raw`
export function clashes(a, b) {
  return a.room === b.room && a.start <= b.end && b.start <= a.end;
}

export function book(list, booking) {
  if (booking.end <= booking.start) throw new Error('Invalid time');
  if (list.some(other => clashes(other, booking))) throw new Error('Room is taken');
  list.push(booking);
  return list;
}

export function cancel(list, id) {
  return list.filter(booking => booking.id !== id);
}
`,
  'src/report.js':raw`
export function freeSlots(list, room, open, close) {
  const slots = [];
  let from = open;
  for (const booking of list.filter(item => item.room === room)) {
    slots.push({ start: from, end: booking.start });
    from = booking.end;
  }
  return slots;
}

export function hoursByRoom(list) {
  const hours = {};
  for (const booking of list) {
    hours[booking.room] = (hours[booking.room] || 0) + Math.round((booking.end - booking.start) / 60 * 100) / 100;
  }
  return hours;
}
`,
  'test/bookings.test.js':head+raw`
import {book,roomFor,parseTime} from '../src/index.js';
const b=(id,room,start,end)=>({id,room,people:2,start,end});
test('books a free room',()=>assert.equal(book([],b('a','x',60,90)).length,1));
test('refuses a clash',()=>assert.throws(()=>book([b('a','x',60,90)],b('b','x',80,100)),/Room is taken/));
test('no room',()=>assert.equal(roomFor([{name:'x',seats:2}],3),null));
test('reads a time',()=>assert.equal(parseTime('09:05'),545));
`},raw`
import * as m from '../src/index.js';
const b=(id,room,start,end)=>({id,room,people:2,start,end});
test('two digits',()=>{assert.equal(m.formatTime(545),'09:05');assert.equal(m.formatTime(0),'00:00');assert.equal(m.formatTime(1439),'23:59')});
test('back to back',()=>{const l=[b('a','x',60,90)];assert.equal(m.book(l,b('b','x',90,120)).length,2);assert.equal(m.book(l,b('c','x',30,60)).length,2);assert.throws(()=>m.book(l,b('d','x',89,120)),/Room is taken/)});
test('the given list stays',()=>{const l=[b('a','x',60,90)],n=m.book(l,b('b','y',60,90));assert.equal(l.length,1);assert.notEqual(n,l);assert.deepEqual(n.map(i=>i.id),['a','b'])});
test('smallest room',()=>{const r=[{name:'big',seats:20},{name:'one',seats:6},{name:'two',seats:6},{name:'tiny',seats:2}];assert.equal(m.roomFor(r,3).name,'one');assert.equal(m.roomFor(r,7).name,'big');assert.equal(m.roomFor(r,21),null);assert.equal(r[0].name,'big')});
test('cancel',()=>{assert.deepEqual(m.cancel([b('a','x',1,2),b('b','x',2,3)],'a').map(i=>i.id),['b']);assert.throws(()=>m.cancel([],'q7'),e=>e.message==='Unknown booking: q7')});
test('free slots',()=>{const l=[b('b','x',600,660),b('a','x',540,600),b('c','y',540,1000),b('d','x',700,720)];assert.deepEqual(m.freeSlots(l,'x',540,1080),[{start:660,end:700},{start:720,end:1080}]);assert.deepEqual(m.freeSlots([],'x',540,1080),[{start:540,end:1080}]);assert.deepEqual(m.freeSlots([b('a','x',540,1080)],'x',540,1080),[]);assert.equal(l[0].id,'b')});
test('hours',()=>assert.deepEqual(m.hoursByRoom([b('a','x',0,50),b('b','x',50,100),b('c','x',100,150),b('d','y',0,20)]),{x:2.5,y:0.33}));
test('unchanged rules',()=>{assert.throws(()=>m.book([],b('a','x',5,5)),/Invalid time/);assert.equal(m.clashes(b('a','x',1,9),b('b','y',1,9)),false)});
`,{'src/index.js':bookingIndex,
  'src/time.js':raw`
export function parseTime(text) {
  const [hours, minutes] = text.split(':').map(Number);
  return hours * 60 + minutes;
}
const two = n => String(n).padStart(2, '0');
export function formatTime(value) {
  return two(Math.floor(value / 60)) + ':' + two(value % 60);
}
`,
  'src/rooms.js':raw`
export function roomFor(rooms, people) {
  return rooms.filter(room => room.seats >= people).sort((a, b) => a.seats - b.seats)[0] || null;
}
`,
  'src/bookings.js':raw`
export function clashes(a, b) {
  return a.room === b.room && a.start < b.end && b.start < a.end;
}
export function book(list, booking) {
  if (booking.end <= booking.start) throw new Error('Invalid time');
  if (list.some(other => clashes(other, booking))) throw new Error('Room is taken');
  return [...list, booking];
}
export function cancel(list, id) {
  if (!list.some(booking => booking.id === id)) throw new Error('Unknown booking: ' + id);
  return list.filter(booking => booking.id !== id);
}
`,
  'src/report.js':raw`
export function freeSlots(list, room, open, close) {
  const slots = [];
  let from = open;
  const add = end => { if (end > from) slots.push({ start: from, end }); };
  for (const booking of list.filter(item => item.room === room).sort((a, b) => a.start - b.start)) { add(booking.start); from = booking.end; }
  add(close);
  return slots;
}
export function hoursByRoom(list) {
  const minutes = {};
  for (const { room, start, end } of list) minutes[room] = (minutes[room] || 0) + end - start;
  return Object.fromEntries(Object.entries(minutes).map(([room, sum]) => [room, Math.round(sum / 60 * 100) / 100]));
}
`});

// Twelve modules that log in different ways.
const logParts=[
  ['accounts',"import { log } from './log.js';\n","  log('info', 'Account opened', { id });"],
  ['backup',"import { log as write } from './log.js';\n","  write('warning', 'Backup is late', { id });"],
  ['billing',"import { log } from './log.js';\n","  if (id > 100) log('error', 'Payment failed', { id });\n  else log('info', 'Payment received');"],
  ['calendar',"import * as logger from './log.js';\n","  logger.log('info', 'Event added', { id });"],
  ['delivery',"import { log } from './log.js';\n\nconst levels = { late: 'warning', lost: 'error' };\n","  for (const state of ['late', 'lost']) log(levels[state], 'Parcel ' + state, { id });"],
  ['export',"import { log } from './log.js';\n","  const args = ['info', 'Export ready', { id }];\n  log(...args);"],
  ['import',"import { log } from './log.js';\n\nconst fail = (message, id) => log('error', message, { id });\n","  fail('Row skipped', id);\n  fail('File closed', id);"],
  ['mail',"import { log } from './log.js';\n","  ['Queued', 'Sent'].forEach(message => log('info', message));"],
  ['orders',"import { log } from './log.js';\n","  log(id > 100 ? 'warning' : 'info', 'Order placed', { id });"],
  ['search',"import { log } from './log.js';\n","  log('info', 'Search finished', undefined);"],
  ['stock',"import { log } from './log.js';\n\nconst warn = log.bind(null, 'warning');\n","  warn('Stock is low', { id });"],
  ['users',"import { log } from './log.js';\n","  [['info', 'User seen'], ['warning', 'Password is old']].forEach(([level, message]) => log(level, message, { id }));"]
];
const logGood={accounts:"  log({ level: 'info', message: 'Account opened', details: { id }, area: 'accounts' });",backup:"  write({ level: 'warn', message: 'Backup is late', details: { id }, area: 'backup' });",
  billing:"  if (id > 100) log({ level: 'error', message: 'Payment failed', details: { id }, area: 'billing' });\n  else log({ level: 'info', message: 'Payment received', area: 'billing' });",
  calendar:"  logger.log({ level: 'info', message: 'Event added', details: { id }, area: 'calendar' });",delivery:"  for (const state of ['late', 'lost']) log({ level: levels[state], message: 'Parcel ' + state, details: { id }, area: 'delivery' });",
  export:"  log({ level: 'info', message: 'Export ready', details: { id }, area: 'export' });",import:"  fail('Row skipped', id);\n  fail('File closed', id);",
  mail:"  ['Queued', 'Sent'].forEach(message => log({ level: 'info', message, area: 'mail' }));",orders:"  log({ level: id > 100 ? 'warn' : 'info', message: 'Order placed', details: { id }, area: 'orders' });",
  search:"  log({ level: 'info', message: 'Search finished', area: 'search' });",stock:"  warn('Stock is low', { id });",
  users:"  [['info', 'User seen'], ['warn', 'Password is old']].forEach(([level, message]) => log({ level, message, details: { id }, area: 'users' }));"};
const logModule=(name,top,body)=>top+'\nexport function run(id) {\n'+body+"\n  return '"+name+" ' + id;\n}\n";
const logIndex=logParts.map(([name])=>'export { run as '+name+(name==='export'||name==='import'?'Data':'')+" } from './"+name+".js';").join('\n')+"\nexport { entries } from './log.js';\n";
const logs=code('log-refactor','Change log in src/log.js as described in docs/logging.md and update every module in src that uses it. Apart from the log entries, the modules must behave as before. Finish with a passing npm test run.',{
  'docs/logging.md':raw`
# New log format

1. log takes one object, { level, message, area, details }, instead of separate arguments.
2. area is the name of the module file that logs, without .js, such as "backup" for src/backup.js.
3. The level "warning" is now called "warn". The only levels are "info", "warn" and "error".
4. log throws a TypeError when it gets anything other than one object, when the level is not one of the three, or when message or area is missing.
5. Each call adds one entry to entries: { level, message, area }, plus details only when details were given.
6. Messages, details, conditions and the order of entries stay the same as before.
`,
  'src/index.js':logIndex,
  'src/log.js':raw`
export const entries = [];

export function log(level, message, details) {
  entries.push({ level, message, ...(details && { details }) });
}
`,
  ...Object.fromEntries(logParts.map(([name,top,body])=>['src/'+name+'.js',logModule(name,top,body)])),
  'test/log.test.js':head+raw`
import * as m from '../src/index.js';
test('modules answer',()=>assert.equal(m.accounts(5),'accounts 5'));
`},raw`
import * as m from '../src/index.js';
import {log} from '../src/log.js';
const seen=(name,id)=>{m.entries.length=0;assert.equal(m[name](id),name.replace('Data','')+' '+id);return m.entries.map(e=>({...e}))};
const e=(level,message,area,id)=>({level,message,area,...(id!==undefined&&{details:{id}})});
test('the new form',()=>{m.entries.length=0;log({level:'warn',message:'x',area:'y'});assert.deepEqual(m.entries,[{level:'warn',message:'x',area:'y'}])});
test('wrong calls',()=>{for(const a of [['info','x'],[],[null],[{level:'warning',message:'x',area:'y'}],[{level:'info',area:'y'}],[{level:'info',message:'x'}],['info','x',{}]])assert.throws(()=>log(...a),TypeError)});
test('simple modules',()=>{assert.deepEqual(seen('accounts',5),[e('info','Account opened','accounts',5)]);assert.deepEqual(seen('backup',5),[e('warn','Backup is late','backup',5)]);assert.deepEqual(seen('calendar',5),[e('info','Event added','calendar',5)]);assert.deepEqual(seen('search',5),[e('info','Search finished','search')])});
test('conditions',()=>{assert.deepEqual(seen('billing',5),[e('info','Payment received','billing')]);assert.deepEqual(seen('billing',500),[e('error','Payment failed','billing',500)]);assert.deepEqual(seen('orders',5),[e('info','Order placed','orders',5)]);assert.deepEqual(seen('orders',500),[e('warn','Order placed','orders',500)])});
test('indirect calls',()=>{assert.deepEqual(seen('delivery',5),[e('warn','Parcel late','delivery',5),e('error','Parcel lost','delivery',5)]);assert.deepEqual(seen('exportData',5),[e('info','Export ready','export',5)]);assert.deepEqual(seen('importData',5),[e('error','Row skipped','import',5),e('error','File closed','import',5)]);assert.deepEqual(seen('stock',5),[e('warn','Stock is low','stock',5)])});
test('lists',()=>{assert.deepEqual(seen('mail',5),[e('info','Queued','mail'),e('info','Sent','mail')]);assert.deepEqual(seen('users',5),[e('info','User seen','users',5),e('warn','Password is old','users',5)])});
`,{'src/log.js':raw`
export const entries = [];
export function log(...args) {
  const [entry] = args;
  if (args.length !== 1 || !entry || typeof entry !== 'object') throw new TypeError('log needs one object');
  const { level, message, area, details } = entry;
  if (!['info', 'warn', 'error'].includes(level) || !message || !area) throw new TypeError('Incomplete log entry');
  entries.push({ level, message, area, ...(details && { details }) });
}
`,...Object.fromEntries(logParts.map(([name,top])=>['src/'+name+'.js',logModule(name,top.replace("late: 'warning'","late: 'warn'").replace("log('error', message, { id })","log({ level: 'error', message, details: { id }, area: 'import' })").replace("log.bind(null, 'warning')","(message, details) => log({ level: 'warn', message, details, area: 'stock' })"),logGood[name])]))});

const cache=code('ttl-cache','Implement the class Cache in src/cache.js as described in docs/cache.md. The visible tests cover only a few rules. Finish with a passing npm test run.',{
  'docs/cache.md':raw`
# Cache

new Cache({ max, ttlMs, now }) keeps at most max entries. now returns the current time in milliseconds and defaults to Date.now.

1. set(key, value, ttl) stores a value. ttl is optional and defaults to ttlMs. The entry expires at the time of set plus its ttl. From that moment on it is gone.
2. Setting an existing key replaces the value and the expiry time.
3. get(key) returns the value, or undefined when there is no live entry. It does not change the expiry time.
4. set and a successful get make the entry the most recently used one. has does not.
5. When set leads to more than max entries, expired entries are dropped first. When there are still more than max, the least recently used one is dropped.
6. has(key) returns true when there is a live entry, otherwise false.
7. delete(key) removes the entry and returns true when a live entry was removed, otherwise false.
8. size is a getter with the number of live entries.
9. keys() returns an array of the live keys, from the least to the most recently used.
10. getOrLoad(key, load) returns a promise. When there is a live entry it behaves like get. Otherwise it calls load(key), stores the result like set and returns it. load may return a promise.
11. While a key is loading, further getOrLoad calls for that key wait for the same load. load is called only once.
12. When load throws or rejects, all waiting calls reject with the same error. Nothing is stored, and the next getOrLoad starts a new load.
13. When set or delete is called for a key while it is loading, the waiting calls still get the loaded value, but it is not stored.
`,
  'src/cache.js':raw`
export class Cache {
  constructor({ max, ttlMs, now = Date.now }) {
    Object.assign(this, { max, ttlMs, now });
    this.entries = new Map();
  }
  set(key, value) { this.entries.set(key, value); }
  get(key) { return this.entries.get(key); }
}
`,
  'test/cache.test.js':head+raw`
import {Cache} from '../src/cache.js';
test('stores',()=>{const c=new Cache({max:2,ttlMs:10,now:()=>0});c.set('a',1);assert.equal(c.get('a'),1);assert.equal(c.get('b'),undefined)});
test('keeps at most max',()=>{const c=new Cache({max:2,ttlMs:10,now:()=>0});for(const k of ['a','b','c'])c.set(k,k);assert.equal(c.get('a'),undefined)});
`},raw`
import {Cache} from '../src/cache.js';
const tick=()=>new Promise(r=>setTimeout(r,20));
const make=(max=3,ttlMs=100)=>{const o={t:0};o.c=new Cache({max,ttlMs,now:()=>o.t});return o};
test('expiry',()=>{const o=make();o.c.set('a',1);o.c.set('b',2,10);o.t=9;assert.equal(o.c.get('b'),2);o.t=10;assert.equal(o.c.get('b'),undefined);assert.equal(o.c.has('b'),false);o.t=99;assert.equal(o.c.get('a'),1);o.t=100;assert.equal(o.c.get('a'),undefined)});
test('replacing',()=>{const o=make();o.c.set('a',1);o.t=60;o.c.set('a',2);o.t=120;assert.equal(o.c.get('a'),2);o.t=160;assert.equal(o.c.has('a'),false)});
test('order of use',()=>{const o=make();for(const k of ['a','b','c'])o.c.set(k,k);o.c.get('a');o.c.has('b');assert.deepEqual(o.c.keys(),['b','c','a']);o.c.set('d',1);assert.deepEqual(o.c.keys(),['c','a','d']);o.c.set('c',2);assert.deepEqual(o.c.keys(),['a','d','c'])});
test('expired entries go first',()=>{const o=make();o.c.set('a',1);o.c.set('b',2,10);o.c.set('c',3);o.t=20;o.c.set('d',4);assert.deepEqual(o.c.keys(),['a','c','d'])});
test('delete and size',()=>{const o=make();o.c.set('a',undefined);o.c.set('b',2,10);assert.equal(o.c.size,2);assert.equal(o.c.has('a'),true);o.t=10;assert.equal(o.c.size,1);assert.equal(o.c.delete('b'),false);assert.equal(o.c.delete('a'),true);assert.equal(o.c.delete('a'),false);assert.equal(o.c.size,0)});
test('loads once',async()=>{const o=make();let n=0,done;const load=key=>{n++;return new Promise(r=>{done=()=>r(key+'!')})};const all=[o.c.getOrLoad('a',load),o.c.getOrLoad('a',load)];await tick();done();assert.deepEqual(await Promise.all(all),['a!','a!']);assert.equal(n,1);assert.equal(await o.c.getOrLoad('a',load),'a!');assert.equal(n,1);assert.equal(await o.c.getOrLoad('b',()=>7),7);assert.equal(o.c.get('b'),7)});
test('failed loads',async()=>{const o=make();const boom=Error('no');const all=[o.c.getOrLoad('a',async()=>{throw boom}),o.c.getOrLoad('a',()=>1)];for(const p of await Promise.allSettled(all))assert.equal(p.reason,boom);assert.equal(o.c.has('a'),false);await assert.rejects(async()=>o.c.getOrLoad('a',()=>{throw boom}),e=>e===boom);assert.equal(await o.c.getOrLoad('a',()=>2),2)});
test('changes while loading',async()=>{const o=make();let done;const slow=()=>new Promise(r=>{done=r});let p=o.c.getOrLoad('a',slow);await tick();o.c.set('a','new');done('old');assert.equal(await p,'old');assert.equal(o.c.get('a'),'new');p=o.c.getOrLoad('b',slow);await tick();o.c.delete('b');done('x');assert.equal(await p,'x');assert.equal(o.c.has('b'),false)});
`,{'src/cache.js':raw`
export class Cache {
  constructor({ max, ttlMs, now = Date.now }) {
    Object.assign(this, { max, ttlMs, now });
    this.entries = new Map();
    this.loading = new Map();
  }
  live(key) { const entry = this.entries.get(key); return entry && entry.until > this.now() ? entry : undefined; }
  set(key, value, ttl = this.ttlMs) {
    this.loading.delete(key);
    this.entries.delete(key);
    this.entries.set(key, { value, until: this.now() + ttl });
    if (this.entries.size > this.max) for (const other of [...this.entries.keys()]) if (!this.live(other)) this.entries.delete(other);
    if (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value);
  }
  get(key) {
    const entry = this.live(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }
  has(key) { return !!this.live(key); }
  delete(key) { this.loading.delete(key); const live = this.has(key); this.entries.delete(key); return live; }
  get size() { return this.keys().length; }
  keys() { return [...this.entries.keys()].filter(key => this.live(key)); }
  async getOrLoad(key, load) {
    if (this.live(key)) return this.get(key);
    if (this.loading.has(key)) return this.loading.get(key);
    const run = (async () => load(key))();
    this.loading.set(key, run);
    try {
      const value = await run;
      if (this.loading.get(key) === run) this.set(key, value);
      return value;
    } finally { if (this.loading.get(key) === run) this.loading.delete(key); }
  }
}
`});

const template=code('template-engine','Implement render in src/render.js so that it follows every rule in docs/templates.md. The visible tests cover only a few rules. Finish with a passing npm test run.',{
  'docs/templates.md':raw`
# Templates

render(template, data) in src/render.js returns text. Text outside of tags is copied as it is. Spaces directly inside the braces of a tag are ignored, so {{ name }} is the same as {{name}}.

1. {{path}} inserts a value. The characters & < > " and ' become &amp; &lt; &gt; &quot; and &#39;.
2. {{{path}}} inserts a value without changing any characters.
3. A path is one name or several names joined by dots, such as user.address.city. When any part is missing, or the value is null or undefined, nothing is inserted. Other values are inserted as String(value).
4. {{#if path}} A {{else}} B {{/if}} inserts A or B. The {{else}} part is optional. A is used unless the value is missing, null, undefined, false, 0, an empty text or an empty array.
5. {{#each path}} A {{else}} B {{/each}} inserts A once for every item of an array. The optional B is used when the array is empty or the value is not an array.
6. Inside A of an each block, {{this}} is the item, {{this.name}} is a field of the item and {{@index}} is the position of the item, starting at 0.
7. Inside an each block, the first name of a path is looked up in the item. When the item is not an object or does not have that name, it is looked up in the item of the next each block outside, and finally in data. this and @index always belong to the innermost each block.
8. Blocks can be nested in any way.
9. When a block is not closed, throw Error("Unclosed block: if") or Error("Unclosed block: each"), for the innermost block that is open at the end.
10. When {{/if}} or {{/each}} does not match the innermost open block, or no block is open, throw Error("Unexpected closing: if") or Error("Unexpected closing: each"), naming the closing tag. The first such tag counts.
`,
  'src/render.js':raw`
export function render(template, data) {
  return template.replace(/{{(\w+)}}/g, (_, name) => data[name]);
}
`,
  'test/render.test.js':head+raw`
import {render} from '../src/render.js';
test('inserts',()=>assert.equal(render('Hi {{name}}!',{name:'Ana'}),'Hi Ana!'));
test('if',()=>assert.equal(render('{{#if on}}yes{{else}}no{{/if}}',{on:true}),'yes'));
`},raw`
import {render as r} from '../src/render.js';
const bad=(text,message)=>assert.throws(()=>r(text,{}),error=>error.message===message);
test('escaping',()=>{assert.equal(r('{{a}}|{{{a}}}',{a:'<b>&"\''}),'&lt;b&gt;&amp;&quot;&#39;|<b>&"\'');assert.equal(r('{{ a }}{{{ a }}}',{a:'&'}),'&amp;&')});
test('paths',()=>{assert.equal(r('{{u.a.c}}-{{u.x.c}}-{{z}}-{{n}}-{{f}}-{{o}}',{u:{a:{c:'Rome'}},n:null,f:false,o:0}),'Rome----false-0')});
test('values are not templates',()=>assert.equal(r('{{a}}',{a:'{{b}} $& $1',b:'no'}),'{{b}} $&amp; $1'));
test('if values',()=>{for(const v of [false,0,'',null,undefined,[]])assert.equal(r('{{#if v}}a{{else}}b{{/if}}',{v}),'b');for(const v of [1,'0',[0],{}])assert.equal(r('{{#if v}}a{{else}}b{{/if}}',{v}),'a');assert.equal(r('x{{#if v}}a{{/if}}y',{}),'xy')});
test('each',()=>{assert.equal(r('{{#each l}}{{@index}}:{{this}};{{/each}}',{l:['a','<']}),'0:a;1:&lt;;');assert.equal(r('{{#each l}}{{this.n}}{{n}} {{/each}}',{l:[{n:1},{n:2}]}),'11 22 ');assert.equal(r('{{#each l}}a{{else}}none{{/each}}{{#each q}}a{{else}}none{{/each}}',{l:[],q:'abc'}),'nonenone')});
test('outer names',()=>{assert.equal(r('{{#each l}}{{n}}{{c}} {{/each}}',{l:[{n:1},{n:2,c:'x'},{}],c:'y',n:9}),'1y 2x 9y ');assert.equal(r('{{#each a}}{{#each b}}{{t}}{{this}}{{@index}} {{/each}}{{@index}};{{/each}}',{a:[{t:'p',b:[1,2]},{t:'q',b:[3]}]}),'p10 p21 0;q30 1;')});
test('nesting',()=>{assert.equal(r('{{#if a}}{{#if b}}1{{else}}2{{/if}}{{else}}{{#if b}}3{{else}}4{{/if}}{{/if}}',{a:1,b:0}),'2');assert.equal(r('{{#each l}}{{#if this.ok}}{{n}}{{else}}-{{/if}}{{/each}}',{l:[{ok:1,n:'a'},{n:'b'}]}),'a-')});
test('unclosed',()=>{bad('{{#if a}}x','Unclosed block: if');bad('{{#if a}}{{#each b}}x','Unclosed block: each')});
test('wrong closing',()=>{bad('x{{/if}}','Unexpected closing: if');bad('{{#if a}}{{#each b}}{{/if}}{{/each}}','Unexpected closing: if');bad('{{#if a}}{{/each}}','Unexpected closing: each')});
`,{'src/render.js':raw`
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function render(template, data) {
  const root = { items: [], other: null }, stack = [root];
  const add = node => { const top = stack.at(-1); (top.other || top.items).push(node); };
  let at = 0;
  for (const match of template.matchAll(/\{\{\{\s*([^{}]+?)\s*\}\}\}|\{\{\s*([^{}]+?)\s*\}\}/g)) {
    add(template.slice(at, match.index));
    at = match.index + match[0].length;
    const tag = match[2];
    if (match[1]) { add({ path: match[1], plain: true }); continue; }
    const open = /^#(if|each)\s+(.+)$/.exec(tag), close = /^\/(if|each)$/.exec(tag);
    if (open) { const block = { type: open[1], path: open[2], items: [], other: null }; add(block); stack.push(block); }
    else if (close) { if (stack.at(-1).type !== close[1]) throw new Error('Unexpected closing: ' + close[1]); stack.pop(); }
    else if (tag === 'else' && stack.length > 1) stack.at(-1).other = [];
    else add({ path: tag });
  }
  add(template.slice(at));
  if (stack.length > 1) throw new Error('Unclosed block: ' + stack.at(-1).type);
  function value(path, scopes) {
    const [first, ...rest] = path.split('.'), inner = scopes.at(-1);
    let found;
    if (first === '@index') found = inner.index;
    else if (first === 'this') found = inner.item;
    else { const scope = scopes.findLast(s => s.item && typeof s.item === 'object' && first in s.item); found = scope?.item[first]; }
    for (const name of rest) found = found?.[name];
    return found;
  }
  const show = (nodes, scopes) => nodes.map(node => {
    if (typeof node === 'string') return node;
    const found = value(node.path, scopes);
    if (node.type === 'if') return show((Array.isArray(found) ? found.length : found) ? node.items : node.other || [], scopes);
    if (node.type === 'each') return Array.isArray(found) && found.length ? found.map((item, index) => show(node.items, [...scopes, { item, index }])).join('') : show(node.other || [], scopes);
    const plain = found == null ? '' : String(found);
    return node.plain ? plain : plain.replace(/[&<>"']/g, c => escapes[c]);
  }).join('');
  return show(root.items, [{ item: data }]);
}
`});

const dates=code('recurring-dates','Implement occurrences in src/recurring.js so that it follows every rule in docs/recurring.md. The visible tests cover only a few rules. Finish with a passing npm test run.',{
  'docs/recurring.md':raw`
# Recurring dates

occurrences(rule, from, count) returns the first count dates of a rule that are on or after from. All dates are texts like "2027-01-31", in the rule as well as in the result. The result is in order of time and may be shorter when the rule ends.

A rule has freq, start and interval. interval defaults to 1.

1. No date before start ever belongs to the rule.
2. freq "daily": start, and then every interval days.
3. freq "weekly": days lists weekdays from "mon", "tue", "wed", "thu", "fri", "sat" and "sun", in any order. Weeks begin on Monday. The week that contains start counts, and then every interval weeks. In a week that counts, all listed days belong to the rule.
4. freq "monthly": day is a number from 1 to 31. The month that contains start counts, and then every interval months. In a month that counts, that day belongs to the rule. When the month is shorter, its last day is used instead.
5. until is optional. It is the last date that may belong to the rule.
6. skip is an optional list of dates that do not belong to the rule. Skipped dates do not use up count.
7. Throw a RangeError when freq is not one of the three, or when interval is not a whole number of at least 1.
`,
  'src/recurring.js':raw`
export function occurrences(rule, from, count) {
  return [];
}
`,
  'test/recurring.test.js':head+raw`
import {occurrences} from '../src/recurring.js';
test('daily',()=>assert.deepEqual(occurrences({freq:'daily',start:'2027-01-01'},'2027-01-01',2),['2027-01-01','2027-01-02']));
`},raw`
import {occurrences as o} from '../src/recurring.js';
test('daily steps',()=>{assert.deepEqual(o({freq:'daily',start:'2027-02-25',interval:3},'2027-02-27',3),['2027-02-28','2027-03-03','2027-03-06']);assert.deepEqual(o({freq:'daily',start:'2027-05-10'},'2027-01-01',1),['2027-05-10'])});
test('weekly days',()=>assert.deepEqual(o({freq:'weekly',days:['fri','mon'],start:'2027-01-06'},'2027-01-01',3),['2027-01-08','2027-01-11','2027-01-15']));
test('every second week',()=>{assert.deepEqual(o({freq:'weekly',days:['sun','tue'],start:'2027-01-06',interval:2},'2027-01-01',4),['2027-01-10','2027-01-19','2027-01-24','2027-02-02']);assert.deepEqual(o({freq:'weekly',days:['mon'],start:'2027-01-10',interval:2},'2027-01-01',2),['2027-01-18','2027-02-01'])});
test('monthly',()=>assert.deepEqual(o({freq:'monthly',day:31,start:'2027-01-31'},'2027-01-31',4),['2027-01-31','2027-02-28','2027-03-31','2027-04-30']));
test('monthly steps',()=>{assert.deepEqual(o({freq:'monthly',day:5,start:'2027-11-20',interval:3},'2027-01-01',2),['2028-02-05','2028-05-05']);assert.deepEqual(o({freq:'monthly',day:30,start:'2027-12-01',interval:2},'2028-01-01',2),['2028-02-29','2028-04-30'])});
test('until and skip',()=>{assert.deepEqual(o({freq:'daily',start:'2027-01-01',until:'2027-01-05',skip:['2027-01-02','2027-01-04']},'2027-01-01',9),['2027-01-01','2027-01-03','2027-01-05']);assert.deepEqual(o({freq:'daily',start:'2027-01-01',skip:['2027-01-02']},'2027-01-01',2),['2027-01-01','2027-01-03']);assert.deepEqual(o({freq:'daily',start:'2027-01-01',until:'2027-01-05'},'2027-02-01',2),[])});
test('bad rules',()=>{for(const r of [{freq:'yearly'},{},{freq:'daily',interval:0},{freq:'daily',interval:1.5},{freq:'daily',interval:'2'}])assert.throws(()=>o({start:'2027-01-01',...r},'2027-01-01',1),RangeError)});
test('far ahead',()=>assert.deepEqual(o({freq:'weekly',days:['wed'],start:'2020-01-01'},'2029-12-30',2),['2030-01-02','2030-01-09']));
`,{'src/recurring.js':raw`
const names = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], DAY = 864e5;
const read = text => Date.parse(text + 'T00:00Z'), show = time => new Date(time).toISOString().slice(0, 10);
export function occurrences(rule, from, count) {
  const { freq, start, interval = 1, days = [], day, until, skip = [] } = rule;
  if (!['daily', 'weekly', 'monthly'].includes(freq) || !Number.isInteger(interval) || interval < 1) throw new RangeError('Invalid rule');
  const first = read(start), found = [], date = new Date(first);
  const last = until === undefined ? Infinity : read(until);
  const monday = first - (date.getUTCDay() + 6) % 7 * DAY;
  for (let step = 0; found.length < count; step += interval) {
    let list, begin;
    if (freq === 'daily') { begin = first + step * DAY; list = [begin]; }
    else if (freq === 'weekly') { begin = monday + step * 7 * DAY; list = names.flatMap((name, i) => days.includes(name) ? [begin + i * DAY] : []); }
    else {
      begin = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + step, 1);
      const length = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + step + 1, 0)).getUTCDate();
      list = [begin + (Math.min(day, length) - 1) * DAY];
    }
    if (begin > last || freq === 'weekly' && !days.length) break;
    for (const time of list) if (time >= first && time <= last && time >= read(from) && !skip.includes(show(time)) && found.length < count) found.push(show(time));
  }
  return found;
}
`});

const pointsIndex="export * from './earn.js';\nexport * from './levels.js';\nexport * from './spend.js';\nexport * from './expire.js';\n";
const points=code('loyalty-rules','Some customers get the wrong number of points. Make the code in src follow every rule in docs/points.md. The visible tests cover only some rules, so compare the code with each rule yourself. Finish with a passing npm test run.',{
  'docs/points.md':raw`
# Loyalty points

A purchase is { id, date, amount, category }. Dates are texts like "2027-03-01". Amounts are in euros.

1. earn(purchase, level) returns the points of a purchase: one point for every full euro. Cents never count.
2. Purchases in the category "gift card" earn nothing.
3. After that, the points are multiplied by the level: silver 1.25, gold 1.5, everyone else 1. The result is rounded down.
4. levelFor(total) returns "gold" from 1000 points, "silver" from 400 points and "basic" below that. Exactly 1000 is gold and exactly 400 is silver.
5. redeem(balance, wanted) returns { balance, discount }. Points can only be used in blocks of 100, and each block gives a discount of 5 euros. Use as many full blocks as wanted and balance allow. The rest of the points stays in the balance.
6. redeem throws a RangeError when wanted is negative or not a whole number.
7. activePoints(entries, today) adds the points of all entries { date, points } that have not expired. Points expire 365 days after their date. On the day exactly 365 days later they are already gone. Entries dated after today do not count yet.
8. expiringSoon(entries, today) returns the entries that are active today and will be gone within the next 30 days, so on or before the day 30 days after today. The entry that expires first comes first. The list passed in stays unchanged.
`,
  'src/index.js':pointsIndex,
  'src/earn.js':raw`
const factors = { silver: 1.25, gold: 1.5 };

export function earn(purchase, level) {
  if (purchase.category === 'giftcard') return 0;
  return Math.floor(purchase.amount * (factors[level] || 1));
}
`,
  'src/levels.js':raw`
export function levelFor(total) {
  if (total > 1000) return 'gold';
  if (total >= 400) return 'silver';
  return 'basic';
}
`,
  'src/spend.js':raw`
export function redeem(balance, wanted) {
  if (wanted < 0) throw new RangeError('Invalid number of points');
  const used = Math.min(balance, Math.floor(wanted / 100) * 100);
  return { balance: balance - used, discount: used / 100 * 5 };
}
`,
  'src/expire.js':raw`
const DAY = 24 * 60 * 60 * 1000;
export const age = (date, today) => Math.round((Date.parse(today) - Date.parse(date)) / DAY);

export function activePoints(entries, today) {
  return entries.filter(entry => age(entry.date, today) <= 365).reduce((sum, entry) => sum + entry.points, 0);
}

export function expiringSoon(entries, today) {
  return entries.sort((a, b) => a.date < b.date ? -1 : 1).filter(entry => age(entry.date, today) >= 335);
}
`,
  'test/points.test.js':head+raw`
import {earn,levelFor,redeem,activePoints} from '../src/index.js';
test('one point per euro',()=>assert.equal(earn({amount:20,category:'food'},'basic'),20));
test('gold from 1000',()=>assert.equal(levelFor(1000),'gold'));
test('full blocks',()=>assert.deepEqual(redeem(500,250),{balance:300,discount:10}));
test('old points',()=>assert.equal(activePoints([{date:'2026-01-01',points:5},{date:'2027-01-01',points:7}],'2027-03-01'),7));
`},raw`
import * as m from '../src/index.js';
const p=(amount,category='food')=>({id:'p',date:'2027-01-01',amount,category});
test('cents never count',()=>{assert.equal(m.earn(p(10.9),'gold'),15);assert.equal(m.earn(p(3.99),'silver'),3);assert.equal(m.earn(p(7),'silver'),8);assert.equal(m.earn(p(0.99)),0)});
test('gift cards',()=>assert.equal(m.earn(p(50,'gift card'),'gold'),0));
test('levels',()=>assert.deepEqual([399,400,999,1000,1001].map(m.levelFor),['basic','silver','silver','gold','gold']));
test('blocks from the balance',()=>{assert.deepEqual(m.redeem(250,900),{balance:50,discount:10});assert.deepEqual(m.redeem(99,100),{balance:99,discount:0});assert.deepEqual(m.redeem(300,300),{balance:0,discount:15})});
test('wrong amounts',()=>{for(const n of [-1,1.5,-100])assert.throws(()=>m.redeem(500,n),RangeError)});
test('expiry day',()=>{assert.equal(m.activePoints([{date:'2026-03-01',points:5}],'2027-02-28'),5);assert.equal(m.activePoints([{date:'2026-03-01',points:5}],'2027-03-01'),0)});
test('future points',()=>assert.equal(m.activePoints([{date:'2027-03-02',points:5},{date:'2027-03-01',points:2}],'2027-03-01'),2));
test('expiring soon',()=>{const l=[{date:'2026-03-31',points:1},{date:'2026-03-02',points:2},{date:'2026-04-01',points:3},{date:'2026-03-01',points:4},{date:'2028-01-01',points:5}],copy=structuredClone(l);assert.deepEqual(m.expiringSoon(l,'2027-03-01').map(e=>e.points),[2,1]);assert.deepEqual(l,copy)});
`,{'src/index.js':pointsIndex,
  'src/earn.js':raw`
const factors = { silver: 1.25, gold: 1.5 };
export function earn(purchase, level) {
  if (purchase.category === 'gift card') return 0;
  return Math.floor(Math.floor(purchase.amount) * (factors[level] || 1));
}
`,
  'src/levels.js':raw`
export function levelFor(total) {
  return total >= 1000 ? 'gold' : total >= 400 ? 'silver' : 'basic';
}
`,
  'src/spend.js':raw`
export function redeem(balance, wanted) {
  if (!Number.isInteger(wanted) || wanted < 0) throw new RangeError('Invalid number of points');
  const used = Math.floor(Math.min(balance, wanted) / 100) * 100;
  return { balance: balance - used, discount: used / 100 * 5 };
}
`,
  'src/expire.js':raw`
const DAY = 24 * 60 * 60 * 1000;
export const age = (date, today) => Math.round((Date.parse(today) - Date.parse(date)) / DAY);
const active = (entry, today) => age(entry.date, today) >= 0 && age(entry.date, today) < 365;
export function activePoints(entries, today) {
  return entries.filter(entry => active(entry, today)).reduce((sum, entry) => sum + entry.points, 0);
}
export function expiringSoon(entries, today) {
  return entries.filter(entry => active(entry, today) && age(entry.date, today) >= 335).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
}
`});

const build=code('build-order','Implement the three functions in src/order.js as described in docs/order.md. The visible tests cover only a few rules. Finish with a passing npm test run.',{
  'docs/order.md':raw`
# Build order

tasks is an object from task name to the list of names it needs, such as { app: ["lib"], lib: [] }. None of the functions may change it.

1. batches(tasks) returns an array of arrays. The first batch has all tasks that need nothing. Every later batch has all tasks that are not in an earlier batch and whose needs are all in earlier batches. Names in a batch are sorted from a to z. No tasks give an empty array.
2. When a task needs a name that is not a task, throw Error("Unknown task: NEED needed by TASK"). When there are several, report the first TASK from a to z and its first unknown NEED in the order of its list.
3. When tasks need each other in a circle, throw Error("Cycle: a > b > c > a"), where every name needs the next one. Start with the first name of the circle from a to z. There is never more than one circle. A task that needs itself gives "Cycle: a > a".
4. Unknown tasks are reported before a circle.
5. batchesFor(tasks, targets) is like batches, but only includes the targets and everything they need directly or indirectly. Rules 2 to 4 apply only to the included tasks. A target that is not a task throws Error("Unknown task: TARGET").
6. affected(tasks, changed) returns a list, sorted from a to z and without repeats, of the changed names and all tasks that need one of them directly or indirectly. It must also work when there is a circle. It never throws.
`,
  'src/order.js':raw`
export function batches(tasks) {}
export function batchesFor(tasks, targets) {}
export function affected(tasks, changed) {}
`,
  'test/order.test.js':head+raw`
import {batches,affected} from '../src/order.js';
test('two batches',()=>assert.deepEqual(batches({app:['lib'],lib:[]}),[['lib'],['app']]));
test('affected',()=>assert.deepEqual(affected({app:['lib'],lib:[]},['lib']),['app','lib']));
`},raw`
import {batches as b,batchesFor as f,affected as a} from '../src/order.js';
const bad=(run,message)=>assert.throws(run,error=>error.message===message);
const t={web:['ui','api'],ui:['core'],api:['core','db'],db:[],core:[],docs:['web'],zed:[]};
test('batches',()=>{const copy=structuredClone(t);assert.deepEqual(b(t),[['core','db','zed'],['api','ui'],['web'],['docs']]);assert.deepEqual(t,copy);assert.deepEqual(b({}),[])});
test('as early as possible',()=>assert.deepEqual(b({a:['b'],b:['c'],c:[],d:['c'],e:['a','c']}),[['c'],['b','d'],['a'],['e']]));
test('unknown needs',()=>{bad(()=>b({z:['q'],m:['a','y','x'],a:[]}),'Unknown task: y needed by m')});
test('circles',()=>{bad(()=>b({s:['m'],m:['k'],k:['x'],x:['m'],o:[]}),'Cycle: k > x > m > k');bad(()=>b({p:['p']}),'Cycle: p > p')});
test('unknown before circles',()=>bad(()=>b({a:['b'],b:['a'],c:['q']}),'Unknown task: q needed by c'));
test('targets',()=>{assert.deepEqual(f(t,['api']),[['core','db'],['api']]);assert.deepEqual(f(t,['ui','db']),[['core','db'],['ui']]);assert.deepEqual(f(t,[]),[]);bad(()=>f(t,['nope']),'Unknown task: nope')});
test('targets ignore other faults',()=>{assert.deepEqual(f({a:['b'],b:['a'],c:['q'],d:[]},['d']),[['d']]);bad(()=>f({a:['b'],b:['a'],c:['a'],d:['q']},['c']),'Cycle: a > b > a')});
test('affected tasks',()=>{assert.deepEqual(a(t,['core']),['api','core','docs','ui','web']);assert.deepEqual(a(t,['zed','db','db']),['api','db','docs','web','zed']);assert.deepEqual(a(t,[]),[]);assert.deepEqual(a({a:['b'],b:['a'],c:['b']},['a']),['a','b','c'])});
`,{'src/order.js':raw`
export function batches(tasks) {
  const names = Object.keys(tasks).sort(), done = new Set(), result = [];
  for (const name of names) for (const need of tasks[name]) if (!Object.hasOwn(tasks, need)) throw new Error('Unknown task: ' + need + ' needed by ' + name);
  while (done.size < names.length) {
    const ready = names.filter(name => !done.has(name) && tasks[name].every(need => done.has(need)));
    if (!ready.length) throw new Error('Cycle: ' + circle(tasks, names.filter(name => !done.has(name))).join(' > '));
    ready.forEach(name => done.add(name));
    result.push(ready);
  }
  return result;
}
function circle(tasks, names) {
  for (const start of names) {
    const walk = (name, trail) => {
      for (const need of tasks[name]) {
        if (need === start) return [...trail, start];
        if (!trail.includes(need)) { const found = walk(need, [...trail, need]); if (found) return found; }
      }
    };
    const found = walk(start, [start]);
    if (found) return found;
  }
}
export function batchesFor(tasks, targets) {
  const wanted = {};
  const add = name => { if (Object.hasOwn(wanted, name) || !Object.hasOwn(tasks, name)) return; wanted[name] = tasks[name]; tasks[name].forEach(add); };
  for (const target of targets) { if (!Object.hasOwn(tasks, target)) throw new Error('Unknown task: ' + target); add(target); }
  return batches(wanted);
}
export function affected(tasks, changed) {
  const found = new Set(changed);
  for (let size = -1; size !== found.size;) { size = found.size; for (const [name, needs] of Object.entries(tasks)) if (needs.some(need => found.has(need))) found.add(name); }
  return [...found].sort();
}
`});

const patch=code('line-patch','Implement apply and invert in src/patch.js as described in docs/patch.md. The visible tests cover only a few rules. Finish with a passing npm test run.',{
  'docs/patch.md':raw`
# Line patches

A text consists of lines separated by \n. apply(text, edits) returns the changed text. An edit is { at, remove, add }. at is a line number of the original text, counted from 1. remove and add are lists of lines without \n. Either may be empty.

1. An edit takes out the lines in remove, which start at line at, and puts the lines in add in their place. With an empty remove, the new lines go directly before line at. at may then also be the number of lines plus 1, which adds to the end.
2. All line numbers refer to the original text, no matter what other edits do. Edits may be given in any order. The result is the same.
3. Edits with an empty remove and the same at are applied in the order in which they are given.
4. Before anything changes, all edits are checked in order of at. The first problem is thrown as an error.
5. When at is not a line number that rule 1 permits, throw Error("No line N") with at as N. When a line to be removed does not exist, throw the same error with the number of the first such line.
6. When a line to be removed is different in the text, throw Error("Line N does not match") with the first such line.
7. When an edit removes a line that an earlier edit in this order already removes, throw Error("Line N is changed twice") with the first such line. This is checked before rules 5 and 6 for that edit.
8. A text that ends with \n has an empty last line, so "a\n" has two lines. The result keeps this form, so apply(text, []) returns text itself.
9. invert(edits) returns edits that undo a valid list of edits: apply(apply(text, edits), invert(edits)) is text again. Neither function changes the lists it was given.
`,
  'src/patch.js':raw`
export function apply(text, edits) { return text; }
export function invert(edits) { return []; }
`,
  'test/patch.test.js':head+raw`
import {apply} from '../src/patch.js';
test('replaces a line',()=>assert.equal(apply('a\nb\nc',[{at:2,remove:['b'],add:['x','y']}]),'a\nx\ny\nc'));
`},raw`
import {apply,invert} from '../src/patch.js';
const bad=(text,edits,message)=>assert.throws(()=>apply(text,edits),error=>error.message===message);
const t='a\nb\nc\nd\n';
test('original line numbers',()=>{const e=[{at:4,remove:['d'],add:['D']},{at:1,remove:['a'],add:['1','2','3']}],copy=structuredClone(e);assert.equal(apply(t,e),'1\n2\n3\nb\nc\nD\n');assert.deepEqual(e,copy);assert.equal(apply(t,[...e].reverse()),'1\n2\n3\nb\nc\nD\n')});
test('only adding',()=>{assert.equal(apply('a\nb',[{at:3,remove:[],add:['c']},{at:1,remove:[],add:['0']}]),'0\na\nb\nc');assert.equal(apply('a\nb',[{at:2,remove:[],add:['x']},{at:2,remove:[],add:['y']}]),'a\nx\ny\nb')});
test('only removing',()=>{assert.equal(apply(t,[{at:2,remove:['b','c'],add:[]}]),'a\nd\n');assert.equal(apply(t,[]),t)});
test('missing lines',()=>{bad('a\nb',[{at:4,remove:[],add:['x']}],'No line 4');bad('a\nb',[{at:3,remove:['x'],add:[]}],'No line 3');bad('a\nb',[{at:2,remove:['b','c'],add:[]}],'No line 3');bad('a\nb',[{at:0,remove:[],add:['x']}],'No line 0')});
test('other text',()=>{bad(t,[{at:2,remove:['b','x'],add:[]}],'Line 3 does not match');bad(t,[{at:4,remove:['x'],add:[]},{at:1,remove:['y'],add:[]}],'Line 1 does not match')});
test('changed twice',()=>{bad(t,[{at:3,remove:['c'],add:[]},{at:2,remove:['b','c'],add:[]}],'Line 3 is changed twice');bad(t,[{at:1,remove:['a','b'],add:[]},{at:2,remove:['z'],add:[]}],'Line 2 is changed twice')});
test('undo',()=>{for(const e of [[{at:2,remove:['b'],add:['x','y']},{at:4,remove:['d'],add:[]}],[{at:4,remove:['d'],add:['e','f','g']},{at:1,remove:['a','b'],add:['z']}],[{at:3,remove:[],add:['n']},{at:1,remove:['a'],add:[]}],[{at:5,remove:[],add:['m','n']}]]){const copy=structuredClone(e),changed=apply(t,e);assert.notEqual(changed,t);assert.equal(apply(changed,invert(e)),t);assert.deepEqual(e,copy)}});
`,{'src/patch.js':raw`
const sorted = edits => edits.map((edit, i) => [edit, i]).sort(([a, i], [b, j]) => a.at - b.at || i - j).map(([edit]) => edit);
export function apply(text, edits) {
  const lines = text.split('\n'), taken = new Set(), order = sorted(edits);
  for (const { at, remove } of order) {
    remove.forEach((_, i) => { if (taken.has(at + i)) throw new Error('Line ' + (at + i) + ' is changed twice'); });
    if (at < 1 || at > lines.length + (remove.length ? 0 : 1)) throw new Error('No line ' + at);
    remove.forEach((line, i) => {
      if (at + i > lines.length) throw new Error('No line ' + (at + i));
      if (lines[at + i - 1] !== line) throw new Error('Line ' + (at + i) + ' does not match');
      taken.add(at + i);
    });
  }
  const result = [];
  for (let n = 1; n <= lines.length + 1; n++) {
    for (const edit of order) if (edit.at === n) result.push(...edit.add);
    if (n <= lines.length && !taken.has(n)) result.push(lines[n - 1]);
  }
  return result.join('\n');
}
export function invert(edits) {
  let shift = 0;
  return sorted(edits).map(({ at, remove, add }) => { const edit = { at: at + shift, remove: [...add], add: [...remove] }; shift += add.length - remove.length; return edit; });
}
`});

// ---------------------------------------------------------------- file tasks
const shifts=(()=>{
  const r=random(11), rates={Anke:18.43,Bram:21.57,Chiara:19.81,Dario:23.96}, rows=[];let n=1;
  for(let d=0;d<14;d++)for(const person of Object.keys(rates))if(r(10)<6){
    const start=[6*60,8*60+30,13*60+15,17*60+45,20*60,22*60+30][r(6)]+r(4)*5, length=240+r(60)*5;
    rows.push({id:'S'+two(n++),person,date:day('2027-03-01',d),start,end:(start+length)%1440});
  }
  const answer={};
  for(const {person,date,start,end} of rows){
    const a=answer[person]??={minutes:0,nightMinutes:0,sundayMinutes:0,pay:0};
    for(let m=start;m<(end<=start?end+1440:end);m++){
      const at=m%1440, sunday=new Date(Date.parse(date+'T00:00Z')+(m>=1440?864e5:0)).getUTCDay()===0, night=at>=22*60||at<6*60;
      a.minutes++;if(night)a.nightMinutes++;if(sunday)a.sundayMinutes++;
      a.pay+=rates[person]/60*(1+(night?.25:0)+(sunday?.5:0));
    }
  }
  for(const a of Object.values(answer))a.pay=cents(clear(a.pay));
  return data('night-shifts','Work out the pay for the shifts in data/shifts.csv with the rules in docs/pay.md and the hourly rates in data/rates.json. Create out/pay.json, an object with one entry per person. Each entry has exactly these keys: minutes, nightMinutes, sundayMinutes and pay (euros, a number).',{
    'data/shifts.csv':'id,person,date,start,end\n'+rows.map(s=>[s.id,s.person,s.date,clock(s.start),clock(s.end)].join(',')).join('\n')+'\n',
    'data/rates.json':json(rates),
    'docs/pay.md':raw`
# Pay

1. A shift begins on its date at start. When end is earlier than start, it ends on the following day. No shift has a break.
2. minutes is the total length of all shifts of a person.
3. nightMinutes are the minutes between 22:00 and 06:00.
4. sundayMinutes are the minutes that fall on a Sunday, from 00:00 to 24:00. For a shift that passes midnight, only the part on the Sunday counts. 2027-03-07 is a Sunday.
5. Every minute is paid with the hourly rate divided by 60. Night minutes get an extra 25 percent of that and Sunday minutes an extra 50 percent. A minute that is both gets an extra 75 percent.
6. Add everything up first. Round only the final pay of each person to cents.
`},'out/pay.json',answer);
})();

const customers=(()=>{
  const r=random(23), first=['Lena','Omar','Tess','Yuki','Pavel','Nora','Ines','Hugo','Mina','Karl','Rosa','Theo'], last=['Brandt','Silva','Okoro','Lind','Novak','Reyes','Dahl','Moss'];
  const people=Array.from({length:44},(_,i)=>{const f=first[i%12],l=last[(i*5+Math.floor(i/12))%8];return {name:f+' '+l,email:(f+'.'+l+(i%3?'':i)+'@example.com').toLowerCase()}});
  const unique=people.filter((p,i)=>people.findIndex(q=>q.email===p.email)===i);
  const messy=e=>{const k=r(4);return k===0?e.toUpperCase():k===1?' '+e:k===2?e[0].toUpperCase()+e.slice(1)+' ':e};
  const phone=()=>r(3)?['+49 30 ','0151-','(040) '][r(3)]+(1000+r(9000))+' '+(100+r(900)):'';
  const files={crm:[],shop:[],support:[]};
  for(const p of unique)for(const [i,source] of ['crm','shop','support'].entries())if(r(10)<[6,6,4][i]||i===2&&!files.crm.concat(files.shop).some(x=>x.key===p.email))
    files[source].push({key:p.email,email:messy(p.email),name:i===0?p.name:i===1?p.name.split(' ').reverse().join(' ').toUpperCase():p.name.split(' ')[0],phone:phone(),since:day('2023-01-01',r(1200))});
  const answer=unique.map(p=>{
    const found=['crm','shop','support'].flatMap(source=>files[source].filter(x=>x.key===p.email).map(x=>({source,...x})));
    return {email:p.email,name:found[0].name,phone:(found.find(x=>x.phone)?.phone||'').replace(/\D/g,''),firstSeen:found.map(x=>x.since).sort()[0],sources:found.map(x=>x.source)};
  }).sort((a,b)=>a.email<b.email?-1:1);
  const shuffle=list=>list.map(x=>[r(1e6),x]).sort((a,b)=>a[0]-b[0]).map(x=>x[1]);
  const table=list=>'email;name;phone;since\n'+shuffle(list).map(x=>[x.email,x.name,x.phone,x.since].join(';')).join('\n')+'\n';
  const field=name=>a=>Array.isArray(a)&&isDeepStrictEqual(a.map(x=>x?.[name]),answer.map(x=>x[name]));
  const item=data('customer-merge','Combine the customer lists in the data folder into out/customers.json as described in docs/merge.md.',{
    'data/crm.csv':table(files.crm),'data/shop.csv':table(files.shop),'data/support.csv':table(files.support),
    'docs/merge.md':raw`
# One customer list

1. The files separate fields with semicolons and have a line with column names.
2. Rows with the same email belong to the same customer. Ignore spaces around the email and upper or lower case.
3. The result is an array with one object per customer, sorted by email from a to z. Each object has exactly these keys: email, name, phone, firstSeen and sources.
4. email is in lower case without spaces around it.
5. name is taken from crm. When the customer is not in crm, take it from shop, otherwise from support. Copy it exactly as written there.
6. phone is the first phone that is not empty, looking in crm, then shop, then support. Keep only its digits, as text. When there is none, use an empty text.
7. firstSeen is the earliest date in the column since over all files.
8. sources lists the files that contain the customer, without .csv, in the order crm, shop, support.
9. No file contains a customer twice.
`},'out/customers.json',answer);
  item.grade=async dir=>{let a;try{a=JSON.parse(await fs.readFile(path.join(dir,'out/customers.json'),'utf8'))}catch{}
    return [...['email','name','phone','firstSeen','sources'].map(name=>[name,field(name)(a)]),['no other fields',isDeepStrictEqual(a,answer)]]};
  return item;
})();

const sessions=(()=>{
  const r=random(37), users=['u01','u02','u03','u04','u05','u06','u07','u08','u09'], paths=['/home','/search','/item','/cart','/pay','/help','/account'], base=[120,430,300,650,900,80,520], rows=[];
  for(const user of users){let t=r(5400);while(t<86400){rows.push({t,user});t+=r(9)?20+r(1500):1500+r(7000)}}
  rows.sort((a,b)=>a.t-b.t||(a.user<b.user?-1:1));
  for(const row of rows){const p=r(7);row.path=paths[p];row.ms=Math.max(5,base[p]+r(301)-150)}
  const byUser={}, all=[];
  for(const user of users){let s;for(const row of rows.filter(x=>x.user===user)){if(!s||row.t-s.end>1800){s={user,start:row.t,end:row.t,requests:0};all.push(s)}s.end=row.t;s.requests++}byUser[user]=all.filter(x=>x.user===user).length}
  const time=t=>'2027-04-12T'+two(Math.floor(t/3600))+':'+two(Math.floor(t/60)%60)+':'+two(t%60);
  const longest=[...all].sort((a,b)=>b.end-b.start-(a.end-a.start));
  if(longest[0].end-longest[0].start===longest[1].end-longest[1].start)throw Error('Tie');
  const mean=Object.fromEntries(paths.map(p=>{const l=rows.filter(x=>x.path===p);return [p,l.reduce((s,x)=>s+x.ms,0)/l.length]}));
  const l=longest[0], answer={sessions:all.length,byUser,longest:{user:l.user,start:time(l.start),end:time(l.end),requests:l.requests},single:all.filter(s=>s.requests===1).length,slowPaths:paths.filter(p=>mean[p]>500).sort()};
  return data('session-report','Analyse logs/access.log. Each line has the time, the user, the path and the duration in milliseconds. A session of a user is a series of requests. A new session begins when more than 30 minutes have passed since the previous request of the same user. Exactly 30 minutes is still the same session. Create out/sessions.json with exactly these keys: sessions (number of sessions of all users), byUser (object of user to number of sessions), longest (object with user, start, end and requests for the session with the most time between its first and last request, where start and end are the times of these requests as written in the log), single (number of sessions with only one request) and slowPaths (sorted list of the paths whose average duration over all their requests is more than 500).',{
    'logs/access.log':rows.map(x=>time(x.t)+' '+x.user+' '+x.path+' '+x.ms).join('\n')+'\n'},'out/sessions.json',answer);
})();

const fifo=(()=>{
  const r=random(41), items=['bolt','cable','hinge','valve'], rows=[], stock={bolt:0,cable:0,hinge:0,valve:0};
  for(let i=0;i<72;i++){
    const item=items[r(4)], kind=stock[item]<12||r(9)<3?'buy':r(7)?'sell':'loss', qty=kind==='buy'?20+r(60):kind==='loss'?1+r(6):5+r(55);
    if(kind==='buy')stock[item]+=qty;else if(qty<=stock[item])stock[item]-=qty;
    rows.push({id:'M'+String(101+i),date:day('2027-01-04',Math.floor(i/3)),item,kind,qty,price:kind==='loss'?'':(kind==='buy'?200:450)+r(150)});
  }
  const answer=Object.fromEntries(items.map(i=>[i,{remaining:0,remainingCost:0,costOfSales:0,revenue:0,lossCost:0}])), rejected=[], lots={bolt:[],cable:[],hinge:[],valve:[]};
  for(const m of rows){
    const list=lots[m.item], a=answer[m.item];
    if(m.kind==='buy'){list.push({qty:m.qty,price:m.price});continue}
    if(list.reduce((s,l)=>s+l.qty,0)<m.qty){rejected.push(m.id);continue}
    let left=m.qty,cost=0;while(left){const l=list[0],take=Math.min(left,l.qty);cost+=take*l.price;l.qty-=take;left-=take;if(!l.qty)list.shift()}
    if(m.kind==='sell'){a.costOfSales+=cost;a.revenue+=m.qty*m.price}else a.lossCost+=cost;
  }
  for(const i of items){answer[i].remaining=lots[i].reduce((s,l)=>s+l.qty,0);answer[i].remainingCost=lots[i].reduce((s,l)=>s+l.qty*l.price,0);for(const k of ['remainingCost','costOfSales','revenue','lossCost'])answer[i][k]/=100}
  if(rejected.length<2)throw Error('Needs rejected rows');
  const mixed=rows.map(x=>[r(1e6),x]).sort((a,b)=>a[0]-b[0]).map(x=>x[1]);
  return data('fifo-stock','Work out the stock from data/movements.csv with the rules in docs/stock.md. Create out/stock.json with exactly these keys: items (object of item name to { remaining, remainingCost, costOfSales, revenue, lossCost }) and rejected (list of movement ids).',{
    'data/movements.csv':'id,date,item,kind,qty,price\n'+mixed.map(m=>[m.id,m.date,m.item,m.kind,m.qty,m.price===''?'':(m.price/100).toFixed(2)].join(',')).join('\n')+'\n',
    'docs/stock.md':raw`
# Stock

1. The rows are in no particular order. Work through them by date, and on the same date by id.
2. buy adds qty pieces that cost price each.
3. sell and loss take out qty pieces. The pieces that were bought first always leave first.
4. When a sell or loss needs more pieces than are in stock at that moment, reject it completely. It changes nothing. List its id in rejected, in the order of processing.
5. remaining is the number of pieces left at the end. remainingCost is what these pieces cost when they were bought.
6. costOfSales is what the sold pieces cost when they were bought. revenue is qty times price of all sales that were not rejected.
7. lossCost is what the lost pieces cost when they were bought.
8. All amounts are euros as numbers with at most two decimals.
`},'out/stock.json',{items:answer,rejected});
})();

const survey=(()=>{
  const r=random(53), groups=['north','south','east','west'], population={north:5200,south:2100,east:3400,west:1300}, rows=[];
  for(let i=1;i<=140;i++){
    const g=groups[[0,0,1,1,1,2,3,3][r(8)]], q=[0,1,2].map(k=>1+Math.min(4,r(5)+(g==='north'&&k===0&&r(2)?1:0)));
    const row={id:'R'+String(i).padStart(3,'0'),group:g,q:q.map(String),seconds:40+r(400)};
    if(r(12)===0)row.q[r(3)]='';if(r(14)===0)row.seconds=10+r(30);if(r(20)===0)row.q[r(3)]=['6','0'][r(2)];
    rows.push(row);
  }
  const good=rows.filter(x=>x.seconds>=60&&x.q.every(v=>/^[1-5]$/.test(v)));
  const total=Object.values(population).reduce((a,b)=>a+b), weight=Object.fromEntries(groups.map(g=>[g,population[g]/total/(good.filter(x=>x.group===g).length/good.length)]));
  const sum=good.reduce((s,x)=>s+weight[x.group],0);
  const scores=Object.fromEntries([0,1,2].map(k=>['q'+(k+1),cents(clear(good.reduce((s,x)=>s+weight[x.group]*Number(x.q[k]),0)/sum))]));
  return data('survey-weights','Evaluate the survey in data/answers.csv with the rules in docs/survey.md and the population in data/population.json. Create out/survey.json with exactly these keys: valid (number of valid rows), excluded (ids of the rows that are not valid, in file order), weights (object of group to weight) and scores (object with q1, q2 and q3).',{
    'data/answers.csv':'id,group,q1,q2,q3,seconds\n'+rows.map(x=>[x.id,x.group,...x.q,x.seconds].join(',')).join('\n')+'\n','data/population.json':json(population),
    'docs/survey.md':raw`
# Survey

1. A row is valid when q1, q2 and q3 are all whole numbers from 1 to 5 and seconds is at least 60. Ignore all other rows completely in the steps below.
2. The weight of a group is its share of the population divided by its share of the valid rows. The share of the population is the number for the group divided by the sum of all numbers in the population file.
3. The score of a question is the weighted average of its answers: add answer times weight over all valid rows, then divide by the sum of the weights of all valid rows.
4. Round the weights to four decimals and the scores to two decimals, but only in the result. Calculate the scores with the exact weights.
`},'out/survey.json',{valid:good.length,excluded:rows.filter(x=>!good.includes(x)).map(x=>x.id),weights:Object.fromEntries(groups.map(g=>[g,Math.round(clear(weight[g],4)*1e4)/1e4])),scores});
})();

const layers=(()=>{
  const files={
    'config/base.json':{app:{name:'Depot',port:8080,debug:false},cache:{ttl:300,hosts:['cache-1']},features:['search','export'],mail:{from:'depot@example.com',footer:'Sent by %APP_NAME%'},limits:{upload:25,users:500}},
    'config/regions/eu.json':{app:{port:8443},cache:{'hosts+':['cache-eu']},limits:{users:800},region:'eu'},
    'config/regions/us.json':{cache:{hosts:['cache-us-1','cache-us-2']},mail:{footer:null},region:'us',limits:{upload:50}},
    'config/stages/test.json':{app:{debug:true,name:'Depot %STAGE%'},'features+':['sandbox'],limits:{users:20}},
    'config/stages/live.json':{cache:{ttl:900,'hosts+':['cache-live-%REGION_CODE%']},features:['search'],app:{debug:null}},
    'config/vars.json':{APP_NAME:'Depot 9',STAGE:'(test)',REGION_CODE:'x7'},
    'config/overrides/eu-live.json':{limits:{upload:100},mail:{from:null,'cc+':['ops@example.com']},'features+':['audit','search']}
  };
  const merge=(a,b)=>{const out=structuredClone(a);for(const [key,v] of Object.entries(b)){
    if(key.endsWith('+')){const k=key.slice(0,-1);out[k]=[...(out[k]||[]),...v]}
    else if(v===null)delete out[key];
    else if(typeof v==='object'&&!Array.isArray(v)&&out[key]&&typeof out[key]==='object'&&!Array.isArray(out[key]))out[key]=merge(out[key],v);
    else out[key]=structuredClone(v)}return out};
  const answer={};
  for(const region of ['eu','us'])for(const stage of ['test','live']){
    let c=merge(merge(files['config/base.json'],files['config/regions/'+region+'.json']),files['config/stages/'+stage+'.json']);
    const o=files['config/overrides/'+region+'-'+stage+'.json'];if(o)c=merge(c,o);
    answer[region+'-'+stage]=JSON.parse(JSON.stringify(c).replace(/%([A-Z_]+)%/g,(_,n)=>files['config/vars.json'][n]));
  }
  return data('config-layers','Work out the final settings for the four combinations of the regions eu and us with the stages test and live. The files are in the config folder and docs/layers.md explains how they are combined. Create out/settings.json with exactly these keys: eu-test, eu-live, us-test and us-live. Each holds the complete settings object of that combination.',{
    ...Object.fromEntries(Object.entries(files).map(([n,v])=>[n,json(v)])),
    'docs/layers.md':raw`
# How settings are combined

1. Start with config/base.json. Apply the file of the region, then the file of the stage. When config/overrides has a file for the combination, such as eu-live.json, apply it last.
2. Applying a file goes key by key. When both sides have an object for a key, combine these two objects in the same way. In every other case the later value replaces the earlier one, lists included.
3. A key that ends with + adds its list to the end of the list with the same name without the +. When there is no such list yet, the new list becomes that list. Repeated values stay. The + never appears in the result.
4. The value null removes the key.
5. At the very end, replace %NAME% inside texts with the value of NAME from config/vars.json. config/vars.json itself is not part of the settings.
`},'out/settings.json',answer);
})();

const fx=(()=>{
  const r=random(67), rate={USD:9200,GBP:11700,SEK:880}, rates=[], tx=[];
  for(let d=0;d<90;d++){const date=day('2027-01-04',d),w=new Date(date+'T00:00Z').getUTCDay();if(w===0||w===6||r(12)===0)continue;for(const c of Object.keys(rate)){rate[c]+=r(61)-30;if(c==='SEK'&&d<9)continue;rates.push([date,c,(rate[c]/1e4).toFixed(4)])}}
  for(let i=1;i<=64;i++)tx.push({id:'T'+String(i).padStart(3,'0'),date:day('2027-01-02',r(88)),currency:['EUR','USD','GBP','SEK'][r(4)],amount:(r(4)?1:-1)*(500+r(90000))});
  const missing=[],byMonth={},byCurrency={};let total=0,largest;
  const rows=tx.map(x=>{
    if(x.currency==='EUR')return {...x,eur:x.amount};
    const found=rates.filter(([d,c])=>c===x.currency&&d<=x.date).at(-1);
    if(!found){missing.push(x.id);return null}
    return {...x,eur:Math.round(cents(clear(x.amount*Math.round(found[2]*1e4)/1e6))*100)};
  }).filter(Boolean);
  for(const x of rows){total+=x.eur;byMonth[x.date.slice(0,7)]=(byMonth[x.date.slice(0,7)]||0)+x.eur;byCurrency[x.currency]=(byCurrency[x.currency]||0)+x.eur;if(!largest||Math.abs(x.eur)>Math.abs(largest.eur))largest=x}
  if(!missing.length)throw Error('Needs a missing rate');
  const euro=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,v/100]));
  return data('fx-statement','Convert the transactions in data/transactions.csv to euros with the rules in docs/exchange.md and the rates in data/rates.csv. Create out/statement.json with exactly these keys: total (euros of all converted transactions), byMonth (object of month such as "2027-01" to euros), byCurrency (object of original currency to euros), largest (object with id and eur for the converted transaction with the largest amount in euros, ignoring the sign) and missing (ids of the transactions without a usable rate, in file order).',{
    'data/transactions.csv':'id,date,currency,amount\n'+tx.map(x=>[x.id,x.date,x.currency,(x.amount/100).toFixed(2)].join(',')).join('\n')+'\n',
    'data/rates.csv':'date,currency,eur\n'+rates.map(x=>x.join(',')).join('\n')+'\n',
    'docs/exchange.md':raw`
# Exchange

1. The column eur in the rates file is the value of one unit of the currency in euros.
2. Use the rate of the day of the transaction. When there is none for that day and currency, use the latest earlier one. Never use a later rate.
3. A transaction without any rate on or before its day is missing. Leave it out of all sums.
4. Transactions in EUR are not converted and are never missing.
5. Round every converted transaction to cents first and add up the rounded amounts.
6. Amounts below zero are refunds. Keep the sign in all sums and in largest.
7. All amounts in the result are numbers with at most two decimals.
`},'out/statement.json',{total:total/100,byMonth:euro(byMonth),byCurrency:euro(byCurrency),largest:{id:largest.id,eur:largest.eur/100},missing});
})();

const actions=data('meeting-actions','Read the six meeting notes in the notes folder in order of date and work out which actions are still open after the last meeting. Create out/actions.json with exactly these keys: open (object of action number, such as "A1", to { owner, due } with the current owner and the current due date as YYYY-MM-DD), done (sorted list of action numbers that were finished) and dropped (sorted list of action numbers that were given up). Sort by number, so A2 comes before A10. An action that was reopened is open again.',{
  'notes/2027-01-11.md':raw`
# Monday 11 January 2027
Present: Priya, Tom, Elif, Marco

- We go ahead with the new label printer. A1: Tom asks two suppliers for offers, due 2027-01-20.
- A2: Elif writes the safety sheet for the workshop, due 2027-01-29.
- The website still shows the old opening hours. A3: Marco corrects them, due 2027-01-13.
- A4: Priya books the hall for the spring fair, due 2027-02-05.
- Tom suggested a second coffee machine. Nobody wanted to take this on, so there is no action.
`,
  'notes/2027-01-18.md':raw`
# Monday 18 January 2027
Present: Priya, Tom, Elif

- A3 is done. Marco sent a message this morning.
- A1: one supplier has answered, the other needs more time. New due date 2027-01-27.
- A5: Tom orders shelves for the archive, due 2027-02-01.
- A6: Elif invites the exhibitors of last year to the fair, due 2027-01-25.
- Priya reminded everybody that A2 is due at the end of the month.
`,
  'notes/2027-01-25.md':raw`
# Monday 25 January 2027
Present: Priya, Elif, Marco

- Tom is ill for some weeks. Marco takes over all open actions from Tom. The due dates stay.
- A6 is done. Eleven exhibitors have agreed so far.
- A7: Priya asks the insurance company about the fair, due 2027-02-08.
- A2: Elif is waiting for the measurements of the noise. Due one week later than planned.
- A8: Marco repairs the gate, due 2027-02-12.
`,
  'notes/2027-02-01.md':raw`
# Monday 1 February 2027
Present: Priya, Elif, Marco

- A1 is done. We take the offer from the second supplier.
- A9: Elif orders the label printer, due 2027-02-04.
- A5: the archive will move next year, so we no longer need the shelves. Dropped.
- The opening hours on the website are wrong again after an update. A3 is reopened. Priya does it this time, due 2027-02-03.
- A4: the hall is free, but the contract is missing. Priya expects it by 2027-02-10, which is the new due date.
`,
  'notes/2027-02-08.md':raw`
# Monday 8 February 2027
Present: Tom, Priya, Elif, Marco

- Tom is back. He takes over A8 from Marco, with the same due date.
- A2 is done.
- A9: the printer is ordered, but the action stays open until it has arrived. New due date 2027-02-19.
- A10: Tom and Marco measure the hall. Marco is responsible, due 2027-02-17.
- A7: the insurance company has questions. Elif takes over, due 2027-02-15.
- A3 is done.
- A11: Priya prints the posters, due 2027-02-26.
`,
  'notes/2027-02-15.md':raw`
# Monday 15 February 2027
Present: Tom, Priya, Marco

- A4 is done, the contract is signed.
- A8: the gate has to be replaced instead of repaired. The landlord does that, so we drop the action.
- A10: the hall is closed this week. Due date moved to 2027-02-24.
- A11: Tom prints the posters, because Priya is on holiday. He needs them two days earlier than planned.
- A12: Marco collects the keys for the hall, due 2027-03-01.
- Elif sent a message: A7 needs another week, so it is now due one week later.
- A6: two more exhibitors have agreed. Nothing else to do.
`},'out/actions.json',{open:{A7:{owner:'Elif',due:'2027-02-22'},A9:{owner:'Elif',due:'2027-02-19'},A10:{owner:'Marco',due:'2027-02-24'},A11:{owner:'Tom',due:'2027-02-24'},A12:{owner:'Marco',due:'2027-03-01'}},done:['A1','A2','A3','A4','A6'],dropped:['A5','A8']});

const access=(()=>{
  const r=random(71), roles=['guest','staff','lead','admin'], areas=['wiki','payroll','servers','archive'], list=[];
  const decide=q=>{
    if(q.blocked)return [false,1];
    if(q.area==='payroll'&&q.team!=='finance'&&q.role!=='admin')return [false,2];
    if(q.area==='servers'&&q.action==='write'&&!q.training)return [false,3];
    if(q.role==='admin')return [true,4];
    if(q.area==='archive')return [q.action==='read'&&q.role!=='guest',5];
    if(q.action==='write'&&(q.hour<7||q.hour>=19)&&q.role!=='lead')return [false,6];
    if(q.area==='wiki')return [q.action==='read'||q.role!=='guest',7];
    if(q.role==='lead'||q.role==='staff'&&q.action==='read')return [true,8];
    return [false,9];
  };
  for(let i=1;list.length<36&&i<4000;i++){
    const q={id:'Q'+two(list.length+1),role:roles[r(4)],team:['finance','support','platform'][r(3)],area:areas[r(4)],action:['read','write'][r(2)],hour:[6,7,9,13,18,19,22][r(7)],training:!!r(2),blocked:r(12)===0};
    if(list.filter(x=>decide(x)[1]===decide(q)[1]).length<4)list.push(q);
  }
  if(new Set(list.map(q=>decide(q)[1])).size!==9)throw Error('Every rule must appear');
  return data('access-review','Decide every request in data/requests.json with the rules in docs/access.md. Create out/decisions.json, an object with one entry per request id. Each entry has exactly these keys: allowed (true or false) and rule (the number of the rule that decided).',{
    'data/requests.json':json(list),
    'docs/access.md':raw`
# Access rules

Go through the rules from 1 to 9. The first rule whose condition is met decides the request. Later rules do not matter then.

1. The person is blocked: refuse.
2. The area is payroll and the person is neither in the finance team nor an admin: refuse.
3. The action is write in the area servers and the person has no training: refuse.
4. The person is an admin: allow.
5. The area is archive: allow when the action is read and the person is not a guest. Otherwise refuse.
6. The action is write, the hour is before 7 or from 19 on, and the person is not a lead: refuse.
7. The area is wiki: refuse when a guest wants to write. Otherwise allow.
8. The person is a lead, or the person is staff and the action is read: allow.
9. Any other request: refuse.
`},'out/decisions.json',Object.fromEntries(list.map(q=>{const [allowed,rule]=decide(q);return [q.id,{allowed,rule}]})));
})();

const timetable=(()=>{
  const r=random(83), rooms=['R1','R2','R3','R4','R5'], teachers=['Adler','Boone','Cruz','Demir','Engel','Falk'], groups=['1a','1b','2a','2b','3a'], days=['Mon','Tue','Wed'], rows=[];
  for(let i=1;i<=54;i++){const start=480+r(17)*30;rows.push({id:'L'+two(i),day:days[r(3)],start,end:start+[45,60,90][r(3)],room:rooms[r(5)],teacher:teachers[r(6)],group:groups[r(5)]})}
  const clash=key=>rows.flatMap((a,i)=>rows.slice(i+1).filter(b=>a.day===b.day&&a[key]===b[key]&&a.start<b.end&&b.start<a.end).map(b=>[a.id,b.id]));
  const busy=Object.fromEntries(teachers.map(t=>[t,rows.filter(x=>x.teacher===t).reduce((s,x)=>s+x.end-x.start,0)]));
  return data('timetable-clashes','Check the lessons in data/lessons.csv. Two lessons clash when they are on the same day and overlap in time. A lesson that starts exactly when another one ends does not overlap with it. Create out/clashes.json with exactly these keys: room, teacher and group (each a list of all pairs of clashing lessons with the same room, teacher or group, as [id, id] with the lower id first, sorted by the first and then the second id), freeRooms (sorted list of the rooms without any lesson that is running on Tue at 11:00, where a lesson is running from its start until just before its end) and teacherMinutes (object of teacher to the total length of all their lessons in minutes, clashing or not).',{
    'data/lessons.csv':'id,day,start,end,room,teacher,group\n'+rows.map(x=>[x.id,x.day,clock(x.start),clock(x.end),x.room,x.teacher,x.group].join(',')).join('\n')+'\n'},'out/clashes.json',{room:clash('room'),teacher:clash('teacher'),group:clash('group'),freeRooms:rooms.filter(x=>!rows.some(l=>l.room===x&&l.day==='Tue'&&l.start<=660&&l.end>660)),teacherMinutes:busy});
})();

// Code and file tasks alternate, so a slow stretch affects both kinds.
export const cases=[csv,shifts,limiter,customers,booking,sessions,logs,fifo,cache,survey,template,layers,dates,fx,points,actions,build,access,patch,timetable];
