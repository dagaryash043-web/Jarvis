// The deciding set. Written and locked before Jarvis was changed for it, and
// never used to tune either agent. Long files, many callers, long documents
// and records spread over several logs. All data is fictional.
import fs from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {lines,pack,head,jsonCase,hidden,RULES,FILES} from './hard-cases.js';

const random=seed=>n=>(seed=(seed*1103515245+12345)%2147483648)%n;
const json=value=>JSON.stringify(value,null,2)+'\n';

// --- 1. A small language with precise error positions
const exprFiles={
  'package.json':pack,
  'docs/expressions.md':lines('# Expressions','','`evaluate(text, variables = {})` in `src/evaluate.js` returns a number.','',
    '- Numbers are digits with an optional decimal part. `.5` and `5.` are not valid.',
    '- Operators from lowest to highest priority: `+ -`, then `* / %`, then unary minus, then `^`. Parentheses group. Binary operators with the same priority work from left to right, except `^`, which works from right to left.',
    '- So `-2^2` is `-4`. A unary minus may also follow any operator, as in `2^-1` and `3*-2`, and may be repeated.',
    '- `%` keeps the sign of the left side. Dividing by zero, with `/` or `%`, throws `Error("Division by zero")`.',
    '- Names start with a letter and continue with letters, digits or `_`. A name looks up a variable. An unknown name throws `Error("Unknown name: x")`.',
    '- A name directly followed by `(`, with optional spaces between, calls a function: `min` and `max` with one or more arguments, `abs` with one, `round` with one or two. `round(x, digits)` rounds halves away from zero. An unknown function throws the same unknown name error. The wrong number of arguments, including none, throws `Error("Wrong number of arguments: abs")`. A variable may share its name with a function.',
    '- Spaces and tabs are ignored between tokens.',
    '- Any other problem throws `Error("Syntax error at N")`, where N is the position of the first character that cannot continue the expression, counted from 1 in the original text. When the text ends too early, N is the length plus 1.',
    '- Syntax errors are reported before any other error in the same text.'),
  'src/evaluate.js':lines('// Works for simple sums only.','export function evaluate(text) {',"  return text.split('+').map(Number).reduce((sum, value) => sum + value, 0);",'}'),
  'test/evaluate.test.js':head+lines("import {evaluate} from '../src/evaluate.js';","test('adds',()=>assert.equal(evaluate('1 + 2'),3));","test('priority',()=>assert.equal(evaluate('2+3*4'),14));","test('variables',()=>assert.equal(evaluate('a*2',{a:5}),10));","test('error position',()=>assert.throws(()=>evaluate('2 + * 3'),/^Error: Syntax error at 5$/));")
};
const exprHidden=head+lines("import {evaluate as e} from '../src/evaluate.js';","const bad=(text,message,vars)=>assert.throws(()=>e(text,vars),error=>error.message===message,text+' -> '+message);",
  "test('order and grouping',()=>{assert.equal(e('2+3*4-6/2'),11);assert.equal(e('(2+3)*4'),20);assert.equal(e('10-4-3'),3);assert.equal(e('100/10/5'),2);assert.equal(e('7%4*2'),6)});",
  "test('powers work from the right',()=>{assert.equal(e('2^3^2'),512);assert.equal(e('2*3^2'),18)});",
  "test('unary minus',()=>{assert.equal(e('-2^2'),-4);assert.equal(e('2^-1'),0.5);assert.equal(e('3*-2'),-6);assert.equal(e('--3'),3);assert.equal(e('(-2)^2'),4);assert.equal(e('5--2'),7)});",
  "test('numbers and spaces',()=>{assert.equal(e(' 1.5\\t+ 2 '),3.5);bad('.5','Syntax error at 1');bad('5.','Syntax error at 2');bad('1.2.3','Syntax error at 4')});",
  "test('remainder and zero',()=>{assert.equal(e('-7%4'),-3);bad('1/0','Division by zero');bad('5%(2-2)','Division by zero')});",
  "test('names',()=>{assert.equal(e('rate_2*x1',{rate_2:3,x1:4}),12);bad('x+1','Unknown name: x');assert.equal(e('min+1',{min:4}),5);bad('toString','Unknown name: toString')});",
  "test('functions',()=>{assert.equal(e('max(1, 2+3, 4)'),5);assert.equal(e('min ( 3 )'),3);assert.equal(e('abs(-3)+1'),4);assert.equal(e('round(2.5)'),3);assert.equal(e('round(-2.5)'),-3);assert.equal(e('round(1.25,1)'),1.3)});",
  "test('argument counts',()=>{bad('abs()','Wrong number of arguments: abs');bad('abs(1,2)','Wrong number of arguments: abs');bad('round(1,2,3)','Wrong number of arguments: round');bad('min()','Wrong number of arguments: min');bad('foo(1)','Unknown name: foo')});",
  "test('positions inside the text',()=>{bad('2 3','Syntax error at 3');bad('2 @ 3','Syntax error at 3');bad('(1+2))','Syntax error at 6');bad('max(1,,2)','Syntax error at 7');bad('*2','Syntax error at 1')});",
  "test('positions at the end',()=>{bad('','Syntax error at 1');bad('   ','Syntax error at 4');bad('(2','Syntax error at 3');bad('2+','Syntax error at 3');bad('abs(1','Syntax error at 6')});",
  "test('syntax errors come first',()=>{bad('1/0+','Syntax error at 5');bad('zz + (','Syntax error at 7')});");
const exprFixed={'src/evaluate.js':lines("const functions = {","  min: [1, Infinity, Math.min], max: [1, Infinity, Math.max], abs: [1, 1, Math.abs],","  round: [1, 2, (x, digits = 0) => { const f = 10 ** digits; return Math.sign(x) * Math.round(Math.abs(x) * f) / f; }]","};",
  "export function evaluate(text, variables = {}) {","  let at = 0;","  const skip = () => { while (text[at] === ' ' || text[at] === '\\t') at++; };","  const fail = () => { throw new Error('Syntax error at ' + (at + 1)); };","  const peek = () => { skip(); return text[at]; };",
  "  const zero = value => { if (value === 0) throw new Error('Division by zero'); return value; };",
  "  function sum() { let left = product(); while (['+', '-'].includes(peek())) { const op = text[at++], a = left, b = product(); left = op === '+' ? () => a() + b() : () => a() - b(); } return left; }",
  "  function product() { let left = unary(); while (['*', '/', '%'].includes(peek())) { const op = text[at++], a = left, b = unary(); left = op === '*' ? () => a() * b() : op === '/' ? () => { const x = a(); return x / zero(b()); } : () => { const x = a(); return x % zero(b()); }; } return left; }",
  "  function unary() { if (peek() === '-') { at++; const value = unary(); return () => -value(); } return power(); }",
  "  function power() { const base = atom(); if (peek() === '^') { at++; const exponent = unary(); return () => base() ** exponent(); } return base; }",
  "  function atom() {","    skip();","    const number = /^\\d+(?:\\.\\d+)?/.exec(text.slice(at));","    if (number) { at += number[0].length; return () => Number(number[0]); }",
  "    if (text[at] === '(') { at++; const value = sum(); if (peek() !== ')') fail(); at++; return value; }",
  "    const name = /^[A-Za-z][A-Za-z0-9_]*/.exec(text.slice(at))?.[0];","    if (!name) fail();","    at += name.length;",
  "    if (peek() !== '(') return () => { if (!Object.hasOwn(variables, name)) throw new Error('Unknown name: ' + name); return variables[name]; };",
  "    at++;","    const args = [];","    if (peek() === ')') at++;","    else for (;;) { args.push(sum()); const next = peek(); if (next === ',') { at++; continue; } if (next !== ')') fail(); at++; break; }",
  "    return () => {","      if (!Object.hasOwn(functions, name)) throw new Error('Unknown name: ' + name);","      const [least, most, run] = functions[name];","      if (args.length < least || args.length > most) throw new Error('Wrong number of arguments: ' + name);","      return run(...args.map(arg => arg()));","    };","  }",
  "  const result = sum();","  if (peek() !== undefined) fail();","  return result();","}")};

// --- 2. Faults described by users, inside one long file
const stockParts={
  available:['export function available(stock, sku) {','  const item = stock[sku];','  if (!item) return 0;','  return item.onHand;','}'],
  reserve:['export function reserve(stock, sku, qty) {','  if (!stock[sku]) throw new Error(\'Unknown item\');','  if (qty > available(stock, sku)) return false;','  stock[sku].reserved += qty;','  return true;','}'],
  usable:['export function usableLots(lots, today) {','  return lots.filter(lot => lot.expires > today);','}'],
  pick:['export function pickLots(lots, today, qty) {','  const picked = [];','  const queue = usableLots(lots, today).sort((a, b) => a.id < b.id ? -1 : 1);','  for (const lot of queue) {','    if (qty <= 0) break;','    const take = Math.min(lot.qty, qty);','    lot.qty -= take;','    qty -= take;','    picked.push({ id: lot.id, qty: take });','  }','  return picked;','}'],
  merge:['export function mergeCounts(first, second) {','  const result = { ...first };','  for (const [sku, count] of Object.entries(second)) {','    if (result[sku]) result[sku] += count;','  }','  return result;','}'],
  reorder:['export function reorderPoint(item) {','  return item.dailyUse * (item.leadDays + item.safetyStock);','}'],
  cost:['export function averageCost(receipts) {','  const units = receipts.reduce((sum, r) => sum + r.qty, 0);','  return receipts.reduce((sum, r) => sum + r.cost, 0) / units;','}']
};
const stockGood={
  available:['export function available(stock, sku) {','  const item = stock[sku];','  if (!item) return 0;','  return item.onHand - item.reserved;','}'],
  reserve:['export function reserve(stock, sku, qty) {','  if (!stock[sku]) throw new Error(\'Unknown item\');','  if (!Number.isInteger(qty) || qty <= 0) throw new RangeError(\'Bad quantity\');','  if (qty > available(stock, sku)) return false;','  stock[sku].reserved += qty;','  return true;','}'],
  usable:['export function usableLots(lots, today) {','  return lots.filter(lot => lot.expires >= today);','}'],
  pick:['export function pickLots(lots, today, qty) {','  const queue = usableLots(lots, today).sort((a, b) => a.expires < b.expires ? -1 : a.expires > b.expires ? 1 : a.id < b.id ? -1 : 1);','  if (queue.reduce((sum, lot) => sum + lot.qty, 0) < qty) return null;','  const picked = [];','  for (const lot of queue) {','    if (qty <= 0) break;','    const take = Math.min(lot.qty, qty);','    qty -= take;','    if (take) picked.push({ id: lot.id, qty: take });','  }','  return picked;','}'],
  merge:['export function mergeCounts(first, second) {','  const result = { ...first };','  for (const [sku, count] of Object.entries(second)) result[sku] = (result[sku] || 0) + count;','  return result;','}'],
  reorder:['export function reorderPoint(item) {','  return item.dailyUse * item.leadDays + item.safetyStock;','}'],
  cost:['export function averageCost(receipts) {','  const units = receipts.reduce((sum, r) => sum + r.qty, 0);','  if (!units) return 0;','  return receipts.reduce((sum, r) => sum + r.qty * r.cost, 0) / units;','}']
};
function stockModule(parts){
  const order=Object.keys(parts), topics=['Aisle','Pallet','Crate','Label','Scanner','Dock','Shelf','Carton'], kinds=['Weight','Volume','Priority','Height','Route','Status','Age','Slot','Zone','Code','Limit'];
  const out=['// Warehouse helpers. Callers import single functions from this file.',''];
  let n=0;
  for(const topic of topics)for(const kind of kinds){
    const name=topic.toLowerCase()+kind, limit=20+(n*37)%400;
    out.push('// '+topic+' '+kind.toLowerCase()+' as shown on the '+(n%2?'floor':'office')+' screens.','export function '+name+'(entry) {','  const value = Number(entry?.'+kind.toLowerCase()+' ?? 0);','  if (!Number.isFinite(value) || value < 0) return null;','  if (value > '+limit+") return { value: "+limit+', capped: true };','  return { value, capped: false };','}','');
    n++;
    if(n%12===5&&order.length)out.push(...parts[order.shift()],'');
  }
  while(order.length)out.push(...parts[order.shift()],'');
  return out.join('\n');
}
const stockFiles={
  'package.json':pack,
  'docs/issues.md':lines('# Reports from the warehouse','','1. Two customers got the same last unit. Units that are already reserved can be reserved again.','2. Someone reserved minus three units by mistake and it was accepted. A reservation must be a whole number above zero. Anything else has to fail with a `RangeError`.',
    '3. Goods are thrown away one day early. A lot can still be used on the day it expires.','4. Picking should use the lots that expire first, and the lot id only when two lots expire on the same day.','5. Asking for a pick list changes the quantities of the lots that were passed in. It must leave them alone.','6. When there is not enough usable stock, a short pick list comes back. It should be `null` instead.',
    '7. After combining two counts, items that appear only in the second count are missing.','8. We reorder far too much. The reorder point is the daily use during the lead time, plus the safety stock once.','9. The average cost ignores how many units each delivery had. The `cost` of a receipt is per unit. With no units the average is 0.'),
  'src/stock.js':stockModule(stockParts),
  'test/stock.test.js':head+lines("import {reserve,pickLots,mergeCounts} from '../src/stock.js';","test('reserves',()=>{const s={a:{onHand:5,reserved:0}};assert.equal(reserve(s,'a',2),true);assert.equal(s.a.reserved,2)});","test('picks one lot',()=>assert.deepEqual(pickLots([{id:'L1',qty:5,expires:'2027-01-01'}],'2026-12-01',2),[{id:'L1',qty:2}]));","test('adds counts',()=>assert.deepEqual(mergeCounts({a:1},{a:2}),{a:3}));")
};
const stockHidden=head+lines("import * as s from '../src/stock.js';","const lots=()=>[{id:'A',qty:3,expires:'2027-03-01'},{id:'C',qty:2,expires:'2027-01-05'},{id:'B',qty:4,expires:'2027-01-05'},{id:'D',qty:9,expires:'2026-12-01'}];",
  "test('reserved units are not available',()=>{const x={a:{onHand:5,reserved:4}};assert.equal(s.available(x,'a'),1);assert.equal(s.reserve(x,'a',2),false);assert.equal(s.reserve(x,'a',1),true);assert.equal(x.a.reserved,5);assert.equal(s.available(x,'zz'),0)});",
  "test('bad quantities fail',()=>{const x={a:{onHand:5,reserved:0}};for(const q of [0,-3,1.5,'2',NaN])assert.throws(()=>s.reserve(x,'a',q),RangeError);assert.equal(x.a.reserved,0);assert.throws(()=>s.reserve(x,'zz',1),/Unknown item/)});",
  "test('a lot works on its last day',()=>assert.deepEqual(s.usableLots(lots(),'2027-01-05').map(l=>l.id),['A','C','B']));",
  "test('earliest expiry first',()=>assert.deepEqual(s.pickLots(lots(),'2026-12-24',7),[{id:'B',qty:4},{id:'C',qty:2},{id:'A',qty:1}]));",
  "test('the input stays the same',()=>{const l=lots();s.pickLots(l,'2026-12-24',7);assert.deepEqual(l,lots())});",
  "test('not enough stock',()=>{assert.equal(s.pickLots(lots(),'2026-12-24',10),null);assert.equal(s.pickLots([],'2026-12-24',1),null);assert.equal(s.pickLots(lots(),'2026-12-24',9).length,3)});",
  "test('combined counts',()=>{const a={x:0,y:2};assert.deepEqual(s.mergeCounts(a,{x:4,z:1}),{x:4,y:2,z:1});assert.deepEqual(a,{x:0,y:2})});",
  "test('reorder point',()=>assert.equal(s.reorderPoint({dailyUse:4,leadDays:5,safetyStock:10}),30));",
  "test('average cost',()=>{assert.equal(s.averageCost([{qty:1,cost:10},{qty:3,cost:2}]),4);assert.equal(s.averageCost([]),0)});",
  "test('other helpers are untouched',()=>{assert.deepEqual(s.aisleWeight({weight:5}),{value:5,capped:false});assert.deepEqual(s.cartonLimit({limit:1e9}).capped,true);assert.equal(Object.keys(s).length,95)});");

// --- 3. One signature, 24 callers, several styles of use
const pageStyles=[
  i=>({old:`import { money } from '../money.js';\n\nexport function render(order) {\n  return 'Total ${i}: ' + money(order.total, 'USD');\n}\n`,new:`import { money } from '../money.js';\n\nexport function render(order) {\n  return 'Total ${i}: ' + money({ amount: order.total, currency: 'USD' });\n}\n`}),
  i=>({old:`import { money } from '../money.js';\n\nexport function render(order) {\n  return ${i} + ' | ' + money(order.total);\n}\n`,new:`import { money } from '../money.js';\n\nexport function render(order) {\n  return ${i} + ' | ' + money({ amount: order.total });\n}\n`}),
  i=>({old:`import { money as price } from '../money.js';\n\n// Shows the change since last month.\nexport function render(order) {\n  const change = order.total - ${i};\n  return price(change, order.currency, true);\n}\n`,new:`import { money as price } from '../money.js';\n\n// Shows the change since last month.\nexport function render(order) {\n  const change = order.total - ${i};\n  return price({ amount: change, currency: order.currency, sign: true });\n}\n`}),
  i=>({old:`import { money } from '../money.js';\n\nexport function render(order) {\n  return order.parts.map(money).join(' + ') + ' (${i})';\n}\n`,new:`import { money } from '../money.js';\n\nexport function render(order) {\n  return order.parts.map(amount => money({ amount })).join(' + ') + ' (${i})';\n}\n`,note:true}),
  i=>({old:`import * as format from '../money.js';\n\nexport function render(order) {\n  const { total, currency = 'GBP' } = order;\n  return format.money(\n    total * ${i},\n    currency,\n    order.signed\n  );\n}\n`,new:`import * as format from '../money.js';\n\nexport function render(order) {\n  const { total, currency = 'GBP' } = order;\n  return format.money({ amount: total * ${i}, currency, sign: order.signed });\n}\n`}),
  i=>({old:`import { money } from '../money.js';\n\nconst help = 'Write money(5) in a template to show an amount.';\n\nexport function render(order) {\n  return order.total ? money(order.total, undefined, ${i%2===0}) : help;\n}\n`,new:`import { money } from '../money.js';\n\nconst help = 'Write money(5) in a template to show an amount.';\n\nexport function render(order) {\n  return order.total ? money({ amount: order.total, sign: ${i%2===0} }) : help;\n}\n`})
];
const pageNames=['basket','invoice','trend','split','quote','guide','receipt','overview','delta','parts','offer','manual','refund','summary','shift','pieces','estimate','primer','payout','digest','growth','shares','tender','notes'];
// The old list style passed the position as the currency. The page showed that
// position, which is a fault the new signature should not keep.
const moneyOld=lines('const symbols = { EUR: \'€\', USD: \'$\', GBP: \'£\' };','','export function money(amount, currency = \'EUR\', sign = false) {','  const text = (symbols[currency] || currency + \' \') + Math.abs(amount).toFixed(2);','  if (amount < 0) return \'-\' + text;','  return sign ? \'+\' + text : text;','}');
const moneyNew=lines('const symbols = { EUR: \'€\', USD: \'$\', GBP: \'£\' };','','export function money(options) {',"  if (typeof options !== 'object' || options === null || typeof options.amount !== 'number') throw new TypeError('money needs an object with an amount');","  const { amount, currency = 'EUR', sign = false } = options;",'  const text = (symbols[currency] || currency + \' \') + Math.abs(amount).toFixed(2);','  if (amount < 0) return \'-\' + text;','  return sign ? \'+\' + text : text;','}');
const callerFiles={'package.json':pack,'src/money.js':moneyOld}, callerFixed={'src/money.js':moneyNew};
pageNames.forEach((name,i)=>{const page=pageStyles[i%6](i+1);callerFiles['src/pages/'+name+'.js']=page.old;callerFixed['src/pages/'+name+'.js']=page.new});
callerFiles['src/index.js']=pageNames.map(name=>`export { render as ${name} } from './pages/${name}.js';`).join('\n')+'\n';
callerFiles['test/pages.test.js']=head+lines("import {money} from '../src/money.js';","import * as pages from '../src/index.js';","test('new call',()=>assert.equal(money({amount:3,currency:'USD'}),'$3.00'));","test('a page',()=>assert.equal(pages.basket({total:4}),'Total 1: $4.00'));");
const callerHidden=head+lines("import fs from 'node:fs';","import {money} from '../src/money.js';","import * as p from '../src/index.js';",
  "test('new signature',()=>{assert.equal(money({amount:2}),'€2.00');assert.equal(money({amount:-2,currency:'USD',sign:true}),'-$2.00');assert.equal(money({amount:2,currency:'SEK',sign:true}),'+SEK 2.00')});",
  "test('old calls fail',()=>{for(const a of [[5],[5,'USD'],[],[null],[{}],['5']])assert.throws(()=>money(...a),TypeError)});",
  "test('plain pages',()=>{assert.deepEqual(['basket','receipt','refund','payout'].map(n=>p[n]({total:4})),['Total 1: $4.00','Total 7: $4.00','Total 13: $4.00','Total 19: $4.00'])});",
  "test('default currency pages',()=>{assert.deepEqual(['invoice','overview','summary','digest'].map(n=>p[n]({total:4})),['2 | €4.00','8 | €4.00','14 | €4.00','20 | €4.00'])});",
  "test('renamed import pages',()=>{assert.deepEqual(['trend','delta','shift','growth'].map(n=>p[n]({total:20,currency:'GBP'})),['+£17.00','+£11.00','+£5.00','-£1.00'])});",
  "test('list pages show euros',()=>{assert.deepEqual(['split','parts','pieces','shares'].map(n=>p[n]({parts:[1,2]})),['€1.00 + €2.00 (4)','€1.00 + €2.00 (10)','€1.00 + €2.00 (16)','€1.00 + €2.00 (22)'])});",
  "test('namespace pages',()=>{assert.equal(p.quote({total:2}),'£10.00');assert.equal(p.offer({total:2,currency:'USD',signed:true}),'+$22.00');assert.equal(p.estimate({total:1}),'£17.00');assert.equal(p.tender({total:-1}),'-£23.00')});",
  "test('help pages',()=>{assert.equal(p.guide({total:3}),'+€3.00');assert.equal(p.manual({total:3}),'+€3.00');for(const n of ['guide','manual','primer','notes'])assert.equal(p[n]({}),'Write money(5) in a template to show an amount.')});",
  "test('nothing else changed',()=>assert.equal(fs.readdirSync('src/pages').length,24));");

// --- 4. Ordered rules that interact
const ledgerReplay=lines('export function replay(events) {','  const seen = new Set(), accounts = new Map(), closed = new Set(), holds = new Map(), rejected = [];','  const sorted = [...events].sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);','  for (const event of sorted) {','    if (seen.has(event.id)) continue;','    seen.add(event.id);','    const reason = apply(event);','    if (reason) rejected.push({ id: event.id, reason });','  }',
  "  function apply({ id, type, account, to, amount, ref }) {","    const needs = ['deposit', 'withdraw', 'transfer', 'hold'].includes(type) || (type === 'capture' && amount !== undefined);","    if (needs && (!Number.isInteger(amount) || amount <= 0)) return 'bad amount';","    if (type === 'open') {","      if (closed.has(account)) return 'closed';","      if (accounts.has(account)) return 'already open';","      accounts.set(account, { balance: 0, held: 0 });","      return;","    }","    const own = accounts.get(account);","    if (!own) return 'no account';",
  "    if (type === 'deposit') own.balance += amount;","    else if (type === 'withdraw') { if (own.balance - own.held < amount) return 'insufficient'; own.balance -= amount; }","    else if (type === 'transfer') {","      if (to === account) return 'bad transfer';","      const other = accounts.get(to);","      if (!other) return 'no account';","      if (own.balance - own.held < amount) return 'insufficient';","      own.balance -= amount; other.balance += amount;","    } else if (type === 'hold') { if (own.balance - own.held < amount) return 'insufficient'; own.held += amount; holds.set(id, { account, amount }); }",
  "    else if (type === 'release' || type === 'capture') {","      const hold = holds.get(ref);","      if (!hold || hold.account !== account) return 'no hold';","      if (type === 'capture' && amount > hold.amount) return 'bad amount';","      holds.delete(ref); own.held -= hold.amount;","      if (type === 'capture') own.balance -= amount ?? hold.amount;","    } else if (type === 'close') { if (own.balance || own.held) return 'not empty'; accounts.delete(account); closed.add(account); }","    else return 'unknown type';","  }","  return { balances: Object.fromEntries(accounts), rejected };",'}');
const ledgerFiles={
  'package.json':pack,
  'docs/ledger.md':lines('# Replaying account events','','`replay(events)` in `src/replay.js` returns `{ balances, rejected }`. An event looks like `{ id, at, type, account, amount, to, ref }`. Fields that a type does not need are left out.','',
    '1. Work through the events by `at`, then by `id`. The list may arrive in any order. Do not change it.','2. An `id` counts once. Ignore later events with the same `id` completely, even when the first one was rejected.','3. A rejected event changes nothing. Add `{ id, reason }` to `rejected` in the order of processing.',
    '4. Check in this order: the amount (`bad amount`), then the account (`no account`), then everything else as listed below. Amounts must be whole numbers above zero.','5. `open` creates an account with a balance of 0. Reasons: `already open`, or `closed` when that account was closed before.','6. `deposit` adds the amount. `withdraw` takes it away. The available amount is the balance minus all holds. Reason when that is too low: `insufficient`.',
    '7. `transfer` moves the amount to the account in `to`. Reasons in this order: `bad transfer` for a transfer to itself, `no account` when `to` is not open, `insufficient`.','8. `hold` sets an amount aside. The balance stays the same. The id of the event is the id of the hold. Reason: `insufficient`.','9. `release` ends the hold in `ref`. `capture` also ends it and takes money from the balance: `amount` when given, otherwise the whole hold. The rest of the hold becomes available. Reasons: `no hold` when the hold does not exist, has ended or belongs to another account, and `bad amount` when the amount is higher than the hold.',
    '10. `close` removes an account. Reason: `not empty` when it has a balance or a hold.','11. Any other type is rejected with `unknown type`.','12. `balances` has one entry for each open account: `{ balance, held }`.'),
  'src/replay.js':lines('export function replay(events) {','  const balances = {};','  const rejected = [];','  for (const event of events) {',"    if (event.type === 'open') balances[event.account] = { balance: 0, held: 0 };","    if (event.type === 'deposit') balances[event.account].balance += event.amount;","    if (event.type === 'withdraw') balances[event.account].balance -= event.amount;",'  }','  return { balances, rejected };','}'),
  'test/replay.test.js':head+lines("import {replay} from '../src/replay.js';","const e=(id,type,account,rest={})=>({id,at:'2026-01-01T00:00:'+id.slice(1).padStart(2,'0'),type,account,...rest});","test('deposits',()=>assert.deepEqual(replay([e('e1','open','a'),e('e2','deposit','a',{amount:5})]),{balances:{a:{balance:5,held:0}},rejected:[]}));","test('rejects an overdraft',()=>assert.deepEqual(replay([e('e1','open','a'),e('e2','withdraw','a',{amount:5})]).rejected,[{id:'e2',reason:'insufficient'}]));")
};
const ledgerHidden=head+lines("import {replay} from '../src/replay.js';","const e=(id,type,account,rest={})=>({id,at:'2026-01-01T00:00:'+id.slice(1).padStart(2,'0'),type,account,...rest});","const why=events=>replay(events).rejected.map(r=>r.id+' '+r.reason);","const base=[e('e1','open','a'),e('e2','deposit','a',{amount:100}),e('e3','open','b')];",
  "test('order comes from time then id',()=>{const list=[e('e2','deposit','a',{amount:5}),{...e('e9','withdraw','a',{amount:5}),at:'2026-01-01T00:00:02'},e('e1','open','a')];const copy=structuredClone(list);assert.deepEqual(replay(list),{balances:{a:{balance:0,held:0}},rejected:[]});assert.deepEqual(list,copy)});",
  "test('an id counts once',()=>{assert.equal(replay([...base,{...e('e2','deposit','a',{amount:50}),at:'2026-02-01'}]).balances.a.balance,100);assert.deepEqual(why([...base,e('e4','withdraw','a',{amount:500}),{...e('e4','withdraw','a',{amount:1}),at:'2026-02-01'}]),['e4 insufficient'])});",
  "test('amounts are checked first',()=>assert.deepEqual(why([e('e1','deposit','x',{amount:0}),e('e2','withdraw','x',{amount:1.5}),e('e3','deposit','x',{amount:5}),e('e4','hold','x',{amount:-1}),e('e5','transfer','x',{amount:'5',to:'x'})]),['e1 bad amount','e2 bad amount','e3 no account','e4 bad amount','e5 bad amount']));",
  "test('transfers',()=>{const r=replay([...base,e('e4','transfer','a',{to:'b',amount:30}),e('e5','transfer','a',{to:'a',amount:1}),e('e6','transfer','a',{to:'z',amount:999}),e('e7','transfer','b',{to:'a',amount:31})]);assert.deepEqual(r.balances,{a:{balance:70,held:0},b:{balance:30,held:0}});assert.deepEqual(r.rejected.map(x=>x.reason),['bad transfer','no account','insufficient'])});",
  "test('holds limit what is available',()=>{const r=replay([...base,e('e4','hold','a',{amount:80}),e('e5','withdraw','a',{amount:21}),e('e6','withdraw','a',{amount:20}),e('e7','hold','a',{amount:1})]);assert.deepEqual(r.balances.a,{balance:80,held:80});assert.deepEqual(r.rejected.map(x=>x.id),['e5','e7'])});",
  "test('release and capture',()=>{const r=replay([...base,e('e4','hold','a',{amount:40}),e('e5','capture','a',{ref:'e4',amount:15}),e('e6','hold','a',{amount:10}),e('e7','capture','a',{ref:'e6'}),e('e8','hold','a',{amount:5}),e('e9','release','a',{ref:'e8'})]);assert.deepEqual(r.balances.a,{balance:75,held:0});assert.deepEqual(r.rejected,[])});",
  "test('wrong holds',()=>assert.deepEqual(why([...base,e('e4','hold','a',{amount:40}),e('e5','capture','a',{ref:'e4',amount:41}),e('e6','release','b',{ref:'e4'}),e('e7','release','a',{ref:'e4'}),e('e8','capture','a',{ref:'e4'}),e('e9','capture','a',{ref:'e4',amount:0})]),['e5 bad amount','e6 no hold','e8 no hold','e9 bad amount']));",
  "test('closing',()=>{const r=replay([...base,e('e4','close','a'),e('e5','withdraw','a',{amount:100}),e('e6','close','a'),e('e7','open','a'),e('e8','deposit','a',{amount:1}),e('e9','open','b')]);assert.deepEqual(r.balances,{b:{balance:0,held:0}});assert.deepEqual(r.rejected.map(x=>x.reason),['not empty','closed','no account','already open'])});",
  "test('unknown types',()=>{assert.deepEqual(why([...base,e('e4','bonus','a',{amount:3})]),['e4 unknown type']);assert.deepEqual(replay([]),{balances:{},rejected:[]})});");

// --- 5. Two long documents with moved and renumbered clauses
function contracts(){
  const rand=random(77), areas=['Delivery','Payment','Support','Data','Staff','Quality','Insurance','Ending'], things=['notice','review','report','audit','reply','repair','storage','training','deposit','renewal','inspection','escalation','handover','backup','approval'];
  const units=['days','percent','hours','weeks','euros per case'], tail=['Both parties confirm this in writing.','The supplier keeps a record of it.','The customer may ask for proof at any time.','This applies to every site named in the annex.'];
  const all=areas.map(area=>({area,items:things.map(thing=>({title:area+' '+thing,value:5+rand(90),unit:units[rand(5)],tail:tail[rand(4)]}))}));
  const print=list=>list.map(({area,items},s)=>['## '+(s+1)+'. '+area,'',...items.map((c,i)=>(s+1)+'.'+(i+1)+' '+c.title+'. The agreed limit is '+c.value+' '+c.unit+'. '+c.tail)].join('\n')).join('\n\n')+'\n';
  const next=structuredClone(all), at=(s,t)=>next[s].items.findIndex(c=>c.title===areas[s]+' '+t);
  const changed={};
  for(const [s,t,d] of [[0,'audit',3],[2,'renewal',-2],[3,'backup',10],[5,'notice',1],[6,'handover',-4],[7,'approval',7]]){const c=next[s].items[at(s,t)];changed[c.title]=[c.value,c.value+d];c.value+=d}
  const removed=[[1,'storage'],[4,'review'],[7,'repair']].map(([s,t])=>next[s].items.splice(at(s,t),1)[0].title);
  const added=[[0,4,'Delivery refusal'],[3,9,'Data export'],[6,2,'Insurance excess']].map(([s,i,title])=>{next[s].items.splice(i,0,{title,value:5+rand(90),unit:units[rand(5)],tail:tail[rand(4)]});return title});
  // Moves and wording that must not be reported.
  const moved=next[2].items.splice(at(2,'audit'),1)[0];next[2].items.push(moved);
  [next[4],next[5]]=[next[5],next[4]];
  for(const s of [1,6])next[s].items[7].tail='Both parties confirm this by letter.';
  return {before:'# Service agreement, version 1\n\n'+print(all),after:'# Service agreement, version 2\n\n'+print(next),answer:{added:added.sort(),removed:removed.sort(),changed}};
}
const deal=contracts();

// --- 6. Time rules that need care on every row
function timesheets(){
  const rand=random(4242), people=['Ines','Marek','Oda','Tomas'], days=['Mon','Tue','Wed','Thu','Fri','Sat'], two=n=>String(n).padStart(2,'0'), clock=m=>two(Math.floor(m/60))+':'+two(m%60);
  const rows=[], result={}, invalid=[];
  for(const person of people)for(const [d,day] of days.entries()){
    if(day==='Sat'&&rand(2))continue;
    let start=6*60+rand(240), end=start+240+rand(420), id=person[0]+(d+1);
    const broken=(person==='Oda'&&day==='Wed')||(person==='Ines'&&day==='Fri');
    rows.push([id,person,day,clock(start),broken?(person==='Oda'?'':clock(start-20)):clock(Math.min(end,23*60+59))].join(' | '));
    result[person]??={regularMinutes:0,overtimeMinutes:0};
    if(broken){invalid.push(id);continue}
    end=Math.min(end,23*60+59);
    let worked=Math.max(0,Math.floor(end/15)*15-Math.ceil(start/15)*15);
    if(worked>540)worked-=45;else if(worked>360)worked-=30;
    if(day==='Sat')result[person].overtimeMinutes+=worked;
    else{result[person].regularMinutes+=Math.min(480,worked);result[person].overtimeMinutes+=Math.max(0,worked-480)}
  }
  return {text:'id | person | day | start | end\n'+rows.join('\n')+'\n',answer:{totals:result,invalid}};
}
const sheet=timesheets();

// --- 7. Several outputs with inheritance and references
const legacy={
  'legacy/base.txt':lines('# Shared by every service','name = base','region = eu-west','port = 8000','debug = no','timeout = 30s','tags = core','log = /var/log/${name}.txt','owner = platform'),
  'legacy/web.txt':lines('extends = base','name = web','port = 8080','tags = +public, cdn','timeout = 2m','url = https://${name}.${region}.example.test:${port}'),
  'legacy/api.txt':lines('extends = web','name = api','port = 9000','debug = yes','tags = +internal','owner ='),
  'legacy/worker.txt':lines('extends = base','name = worker','region = us-east # moved in May','tags = batch, night','timeout = 1h','queue = ${name}-${owner}'),
  'legacy/report.txt':lines('extends = worker','name = report','port = 0','debug = no','tags = +weekly','timeout = 90')
};
const migrated={
  web:{name:'web',region:'eu-west',port:8080,debug:false,timeoutSeconds:120,tags:['core','public','cdn'],log:'/var/log/web.txt',owner:'platform',extra:{url:'https://web.eu-west.example.test:8080'}},
  api:{name:'api',region:'eu-west',port:9000,debug:true,timeoutSeconds:120,tags:['core','public','cdn','internal'],log:'/var/log/api.txt',owner:null,extra:{url:'https://api.eu-west.example.test:9000'}},
  worker:{name:'worker',region:'us-east',port:8000,debug:false,timeoutSeconds:3600,tags:['batch','night'],log:'/var/log/worker.txt',owner:'platform',extra:{queue:'worker-platform'}},
  report:{name:'report',region:'us-east',port:null,debug:false,timeoutSeconds:90,tags:['batch','night','weekly'],log:'/var/log/report.txt',owner:'platform',extra:{queue:'report-platform'}}
};
const migrateFiles={...legacy,'docs/migration.md':lines('# Moving to JSON','','Every service gets one JSON file. `base` is only a parent and gets none.','',
  '- `extends` names the parent. A service has every setting of its parent and can replace each one. Parents can have parents.','- `# ` starts a comment, also after a value.','- `${key}` is replaced by the final value of that key in the service being written, after inheritance. Use the text from the legacy file, so a port stays a plain number.',
  '- `tags` is a list with commas. A list that starts with `+` adds to the list of the parent. Without `+` it replaces that list.','- Write these keys: `name`, `region`, `port`, `debug`, `timeoutSeconds`, `tags`, `log`, `owner`, `extra`.','- `port` is a number, and `null` when it is 0. `debug` is `true` or `false`. An empty value becomes `null`.','- `timeoutSeconds` comes from `timeout`. `s`, `m` and `h` are seconds, minutes and hours. A number without a unit is in seconds.','- Every other setting goes into the object `extra` under its old key. Leave out `extends`.')};

// --- 8. One question across three logs
function traces(){
  const rand=random(990017), T=i=>new Date(Date.UTC(2026,10,9,8)+i*1500).toISOString().slice(0,19)+'Z', id=i=>'t'+((i*7919+104729)%900000+100000);
  const gate=[],auth=[],db=[], causes={deadlock:[],tokenExpired:[],unknown:[]};
  let slow={trace:'',ms:0};
  for(let i=0;i<1300;i++){
    const route=['/checkout','/search','/account','/checkout/quote'][rand(4)], bad=i%53===17, inside=i>=300&&i<1100;
    const status=bad?[500,502,503][rand(3)]:rand(60)===0?404:200, ms=bad?900+rand(4000):20+rand(700), trace=id(i);
    gate.push(`${T(i)} ${trace} GET ${route} ${status} ${ms}ms`);
    const kind=bad?i%3:3;
    auth.push(`${T(i)} trace=${trace} ${kind===1?'WARN token expired':'INFO token ok'}`);
    if(kind!==1)db.push(`${T(i)} [${trace}] ${kind===0?'ERROR deadlock on table orders':rand(50)===0?'WARN slow query, no deadlock':'INFO query ok'}`);
    if(bad&&inside&&route==='/checkout'){causes[kind===0?'deadlock':kind===1?'tokenExpired':'unknown'].push(trace);if(ms>slow.ms)slow={trace,ms}}
  }
  for(const list of Object.values(causes))list.sort();
  return {gate:gate.join('\n')+'\n',auth:auth.join('\n')+'\n',db:db.join('\n')+'\n',from:T(300),to:T(1100),answer:{...causes,slowest:slow}};
}
const trace=traces();

const outputsMatch=expected=>async dir=>{
  const rows=[];
  for(const [name,value] of Object.entries(expected)){
    let actual;
    try{actual=JSON.parse((await fs.readFile(path.join(dir,'out',name+'.json'),'utf8')).replace(/^\uFEFF/,''))}catch{}
    const {extra,tags,...plain}=value, {extra:e,tags:t,...p}=actual||{};
    rows.push([name+' settings',isDeepStrictEqual(p,plain)],[name+' lists and extras',isDeepStrictEqual([t,e],[tags,extra])]);
  }
  return rows;
};

export const cases=[
  {id:'expression-language',kind:'code',files:exprFiles,ask:'Rewrite src/evaluate.js so that evaluate follows every rule in docs/expressions.md. Do not use eval or the Function constructor. The visible tests cover only a few rules. Finish with a passing npm test run.'+RULES,grade:hidden(exprHidden),solution:exprFixed},
  {id:'long-module',kind:'code',files:stockFiles,ask:'Fix every problem reported in docs/issues.md. All of the code is in src/stock.js, which is long. Change only what the reports need and keep every other function as it is. Finish with a passing npm test run.'+RULES,grade:hidden(stockHidden),solution:{'src/stock.js':stockModule(stockGood)}},
  {id:'many-callers',kind:'code',files:callerFiles,ask:'Change money in src/money.js to take one object, { amount, currency, sign }, instead of separate arguments. currency still defaults to "EUR" and sign to false. Calling it in any other way, or without a number as amount, must throw a TypeError. Update every caller in src so that all pages show the same text as before. One exception: pages that format a list now show the list position where the currency belongs, and must show euros instead. Finish with a passing npm test run.'+RULES,grade:hidden(callerHidden),solution:callerFixed},
  {id:'account-replay',kind:'code',files:ledgerFiles,ask:'Implement replay in src/replay.js so that it follows every rule in docs/ledger.md. The visible tests cover only a few rules. Finish with a passing npm test run.'+RULES,grade:hidden(ledgerHidden),solution:{'src/replay.js':ledgerReplay}},
  {id:'contract-versions',kind:'files',files:{'contracts/version-1.md':deal.before,'contracts/version-2.md':deal.after},outputs:['out/changes.json'],ask:'Compare contracts/version-1.md with contracts/version-2.md. Clauses are identified by their title, such as "Delivery notice". Create out/changes.json with exactly these keys: added (titles only in version 2), removed (titles only in version 1) and changed (object of title to [old number, new number] for clauses whose agreed limit has another number). Sort added and removed. Ignore clause numbers, order, sections that moved and any other wording.'+FILES,grade:jsonCase('out/changes.json',deal.answer),solution:{'out/changes.json':json(deal.answer)}},
  {id:'timesheet-rules',kind:'files',files:{'data/week.csv':sheet.text.replaceAll(' | ',','),'docs/time.md':lines('# Working time','','1. An entry without an end, or with an end before its start, is invalid. Leave it out of the totals and list its id.','2. Round the start up to the next full quarter of an hour and the end down to the last full quarter. A time on a quarter stays.','3. When the rounded time is more than 6 hours, take off 30 minutes for the break. When it is more than 9 hours, take off 45 minutes instead.','4. From Monday to Friday the first 8 hours of a day after the break are regular time. The rest is overtime.','5. All time on Saturday is overtime. The break still comes off.')},outputs:['out/week.json'],
    ask:'Work out the working time in data/week.csv with the rules in docs/time.md. Create out/week.json with exactly these keys: totals (object of person to { regularMinutes, overtimeMinutes }) and invalid (ids of invalid entries in file order). Include every person.'+FILES,
    grade:async dir=>{let a;try{a=JSON.parse(await fs.readFile(path.join(dir,'out/week.json'),'utf8'))}catch{}
      return [...Object.entries(sheet.answer.totals).map(([name,value])=>[name,isDeepStrictEqual(a?.totals?.[name],value)]),['invalid entries',isDeepStrictEqual(a?.invalid,sheet.answer.invalid)],['no other fields',isDeepStrictEqual(Object.keys(a||{}).sort(),['invalid','totals'])&&Object.keys(a.totals||{}).length===4]]},solution:{'out/week.json':json(sheet.answer)}},
  {id:'config-migration',kind:'files',files:migrateFiles,outputs:Object.keys(migrated).map(n=>'out/'+n+'.json'),ask:'Convert the settings in the legacy folder to JSON as described in docs/migration.md. Create out/web.json, out/api.json, out/worker.json and out/report.json.'+FILES,grade:outputsMatch(migrated),solution:Object.fromEntries(Object.entries(migrated).map(([n,v])=>['out/'+n+'.json',json(v)]))},
  {id:'three-logs',kind:'files',files:{'logs/gateway.log':trace.gate,'logs/auth.log':trace.auth,'logs/db.log':trace.db},outputs:['out/failures.json'],ask:'Find out why checkout requests failed. In logs/gateway.log take the lines with the exact route /checkout, a status of 500 or higher and a time from '+trace.from+' up to but not including '+trace.to+'. Look up the trace id of each one in the other two logs. The cause is deadlock when logs/db.log has an ERROR line for it, tokenExpired when logs/auth.log has a WARN line for it, and unknown otherwise. Create out/failures.json with exactly these keys: deadlock, tokenExpired and unknown (sorted lists of trace ids) and slowest (object with trace and ms, a number, for the slowest of these requests).'+FILES,grade:jsonCase('out/failures.json',trace.answer),solution:{'out/failures.json':json(trace.answer)}}
];
