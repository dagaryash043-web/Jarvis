import { marked } from '/vendor/marked.js';
import { renderMarkdown } from './markdown.js';
import { el } from './ui.js';

// Motion for the main window. The looks are in motion.css. Every element rests
// visible and in place, so an animation that is cut short leaves nothing behind.
const root = document.documentElement;
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const EASE = 'cubic-bezier(.2,.8,.2,1)';
const RISE = 200;

export const still = () => document.hidden || reduce.matches || root.dataset.motion === 'reduced';

// The marks only start an animation. Without this, a chat that is hidden and
// shown again would play it a second time.
for (const type of ['animationend', 'animationcancel']) {
  document.addEventListener(type, ({ target }) => {
    if (!target.dataset) return;
    for (const mark of ['enter', 'ticked', 'flash']) delete target.dataset[mark];
  });
}

const mark = (node, name, value = '') => { if (node && !still()) node.dataset[name] = value; };
export const flash = node => mark(node, 'flash');
export const ready = () => { root.dataset.ready = ''; };

/* ---------- messages ---------- */

// Only messages that join the chat on screen rise in. Opening a chat brings a
// new chat object, so its messages just appear.
const views = new WeakMap();
export function enterNew(list, chat) {
  const old = views.get(list), same = !!chat && old?.chat === chat;
  const { seen } = same ? old : { seen: new WeakMap() };
  views.set(list, { chat, seen });
  const now = performance.now();
  let fresh = 0;
  (chat?.messages || []).forEach((message, i) => {
    const row = list.children[i], known = seen.get(message);
    // A continued reply takes the place of one that was already there.
    const at = known ? known.at : same && !still() && !(message.streaming && message.content) ? now + 40 * fresh++ : -RISE;
    seen.set(message, { at, streaming: message.streaming });
    if (now - at < RISE) {
      mark(row, 'enter', 'rise');
      row.style.animationDelay = Math.round(at - now) + 'ms'; // a rebuilt row carries on where it was
    }
    if (known?.streaming && !message.streaming) {
      for (const part of row.querySelectorAll('.message-body > :not(.message-meta,.message-content,.activity-bar,.project-terminal)')) mark(part, 'enter', 'fade');
    }
  });
}

// A finished reply is drawn again. Whoever scrolled up to read stays there.
export function keepPlace(scroll, draw) {
  const top = scroll.scrollTop, away = scroll.scrollHeight - top - scroll.clientHeight >= 90;
  draw();
  if (away) scroll.scrollTop = top;
}

/* ---------- streamed text ---------- */

// Hold back what would flash as something else for a moment: "-" under a line
// turns it into a heading, "1" may become a list and "|" a table.
const unsettled = text => text.replace(/(^|\n)[ \t]*[-+*_=#>~`|]+[ \t]*$|(\n)[ \t]*\d{1,3}[.)]?[ \t]*$/, '$1$2')
  .replace(/(^|\n\n)\|[^\n]*(?:\n[ \t|:-]*)?$/, '$1');

// Show bold text, code and links as such before their closing characters arrive.
function closeOpen(text) {
  const at = text.lastIndexOf('\n') + 1;
  let line = text.slice(at).replace(/\[([^\]]*)\]\([^)\s]*$/, '$1');
  const plain = line.replace(/`[^`]*`/g, '');
  if (plain.includes('`')) line = line.endsWith('`') ? line.slice(0, -1) : line + '`';
  else if (plain.split('**').length % 2 === 0) line = line.endsWith('**') ? line.slice(0, -2) : line.replace(/[*\s]+$/, '') + '**';
  return text.slice(0, at) + line;
}

const blocks = text => [...renderMarkdown(text).childNodes].filter(node => node.nodeType === 1 || node.data?.trim());

// Bring a node up to date in place: selections, scroll positions and running
// animations survive, and only the end of the text is laid out again.
function morph(old, next) {
  if (old.nodeName !== next.nodeName) return old.replaceWith(next);
  if (old.nodeType !== 1) {
    if (next.data.startsWith(old.data)) { if (next.length > old.length) old.appendData(next.data.slice(old.length)); }
    else old.data = next.data;
    return;
  }
  if (old.dataset.action) return; // a Copy button keeps its own state
  for (const { name, value } of next.attributes) if (old.getAttribute(name) !== value) old.setAttribute(name, value);
  const before = [...old.childNodes], after = [...next.childNodes];
  after.forEach((node, i) => before[i] ? morph(before[i], node) : old.append(node));
  for (const extra of before.slice(after.length)) extra.remove();
}

const streams = new WeakMap();
/**
 * Draw a growing reply. Finished blocks are left alone, so a long reply costs
 * the same per frame as a short one. Text that arrives in bursts is spread over
 * a few frames; returns false while some of it is still to be shown.
 * The finished reply is drawn from its full text by renderCurrentChat.
 */
export function streamMarkdown(content, source) {
  const now = performance.now(), calm = still();
  let view = streams.get(content);
  if (!view || source.length < view.shown) {
    view = { shown: content.childNodes.length ? source.length : 0, done: 0, nodes: 0, at: now - 16 };
    streams.set(content, view);
    content.replaceChildren();
  }
  const quiet = calm || (view.shown === source.length && !view.nodes);
  const gap = source.length - view.shown;
  const share = 1 - Math.exp(-Math.min(50, now - view.at) / 60);
  view.shown += calm || gap > 900 ? gap : Math.min(gap, Math.max(3, Math.ceil(gap * share)));
  if (/[\ud800-\udbff]/.test(source[view.shown - 1])) view.shown++;
  view.at = now;

  const put = nodes => {
    nodes.forEach((node, i) => {
      const old = content.childNodes[view.nodes + i];
      if (old) return morph(old, node);
      if (!quiet && node.dataset) node.dataset.enter = 'fade';
      content.append(node);
    });
    while (content.childNodes.length > view.nodes + nodes.length) content.lastChild.remove();
  };
  let tail = unsettled(source.slice(view.done, view.shown));
  const tokens = marked.lexer(tail);
  let last = tokens.findLastIndex(token => token.type !== 'space');
  // Raw HTML can span several blocks. Keep everything from there on together.
  const html = tokens.findIndex(token => token.type === 'html');
  if (html >= 0) last = Math.min(last, html);
  const finished = tokens.slice(0, Math.max(0, last)).map(token => token.raw).join('');
  if (finished && tail.startsWith(finished)) {
    const nodes = blocks(finished);
    put(nodes);
    view.nodes += nodes.length;
    view.done += finished.length;
    tail = tail.slice(finished.length);
  }
  put(blocks(tokens[last]?.type === 'code' ? tail : closeOpen(tail)));
  return view.shown >= source.length;
}

/* ---------- what Jarvis is doing ---------- */

const verbs = [
  [/^web_search$/, 'Searching the web'], [/^fetch_page$/, 'Reading a web page'],
  [/search|find|recall/i, 'Searching'], [/test|preview|check|calculate|convert|analy/i, 'Checking'],
  [/read|inspect|list|output|load|result|jobs|windows|screenshot/i, 'Reading'],
  [/run|shell|exec|command/i, 'Running a command'],
  [/create|edit|patch|update|arrange|generate|remember|forget/i, 'Writing']
];
// Progress text always belongs to the latest step, so it comes first.
export function stepTitle(message, steps) {
  if (message.progress) return message.progress.replace(/(?:…|\.+)$/, '');
  const step = steps.findLast(item => item.status === 'running');
  return step ? verbs.find(([names]) => names.test(step.name))?.[1] || 'Running a step' : 'Thinking';
}

const started = new WeakMap();
let timer = 0;
const clocks = () => document.querySelectorAll('.thinking > summary > .activity-time');
function paintClock(node) {
  const seconds = Math.floor((Date.now() - node.dataset.since) / 1000);
  node.textContent = seconds < 1 ? '' : seconds < 60 ? seconds + ' s' : Math.floor(seconds / 60) + ' min ' + seconds % 60 + ' s';
}
// One timer for all clocks. It ends with the last one and rests while hidden.
function runClocks() {
  clearTimeout(timer);
  timer = 0;
  if (document.hidden) return;
  const nodes = clocks();
  nodes.forEach(paintClock);
  if (nodes.length) timer = setTimeout(runClocks, 1000 - (Date.now() - nodes[0].dataset.since) % 1000);
}
document.addEventListener('visibilitychange', runClocks);
export function elapsed(message) {
  if (!message.streaming) return null;
  if (!started.has(message)) started.set(message, Date.now());
  // Hidden from screen readers: the message list announces every change.
  const node = el('span', { className: 'activity-time', attrs: { 'aria-hidden': 'true' }, dataset: { since: started.get(message) } });
  paintClock(node);
  timer ||= setTimeout(runClocks, 0);
  return node;
}

// Update a list of steps in place, so a step can tick off instead of being redrawn.
export function syncSteps(list, rows) {
  if (list.isConnected) timer ||= setTimeout(runClocks, 0);
  rows.forEach((row, i) => {
    const old = list.children[i];
    if (!old) {
      if (list.isConnected) mark(row, 'enter', 'fade');
      return list.append(row);
    }
    if (old.dataset.status === row.dataset.status && old.textContent === row.textContent) return;
    if (old.dataset.status !== row.dataset.status) mark(row, 'ticked');
    old.replaceWith(row);
  });
  while (list.children.length > rows.length) list.lastElementChild.remove();
}

// The same for the parts of a running task card, which arrive as new nodes.
export function swapPart(old, next) {
  if (!old || !next) return;
  const before = old.querySelectorAll('li');
  next.querySelectorAll('li').forEach((row, i) => {
    if (!before[i]) mark(row, 'enter', 'fade');
    else if (before[i].dataset.status !== row.dataset.status) mark(row, 'ticked');
  });
  old.replaceWith(next);
}

/* ---------- sidebar ---------- */

// Nothing moves until the owner has done something, so starting up stays calm.
let touched = false, press = null;
document.addEventListener('keydown', () => { touched = true; press = null; }, true);
document.addEventListener('pointerdown', event => { touched = true; press = event; }, true);

function watchList(list) {
  const read = () => new Map([...list.children].map(row => [row.dataset.chatId || row.querySelector('[data-id]')?.dataset.id, row]));
  let shown = read();
  new MutationObserver(() => {
    const before = shown, rows = [...list.children];
    shown = read();
    if (!touched || still() || !list.clientHeight || rows.some(row => row.matches('.history-item'))) return;
    const was = [...before.keys()], now = [...shown.keys()];
    const added = now.filter(id => !before.has(id)), removed = was.filter(id => !shown.has(id));
    // One change at a time. Filters and searches replace the list without a show.
    if (added.length + removed.length > 1 || !was.length && now.length > 1) return;
    const at = added.length ? now.indexOf(added[0]) : removed.length ? was.indexOf(removed[0]) : 0;
    const from = added.length || removed.length ? rows.length : was.indexOf(now[0]);
    if (from < 1 && !removed.length && !added.length) return;
    const height = rows.length > 1 ? rows[1].offsetTop - rows[0].offsetTop : (rows[0]?.offsetHeight || 40) + 2;
    const first = Math.floor(list.scrollTop / height), end = first + Math.ceil(list.clientHeight / height) + 1;
    const move = (row, frame) => row.animate([frame, {}], { duration: 180, easing: EASE });
    for (let i = Math.max(first, removed.length ? at : at + 1); i < Math.min(end, rows.length, from + 1); i++) {
      move(rows[i], { transform: 'translateY(' + (removed.length ? height : -height) + 'px)' });
    }
    if (added.length && rows[at]) move(rows[at], { opacity: 0, transform: 'translateX(-14px)' });
    else if (!removed.length) move(rows[0], { opacity: 0, transform: 'translateY(' + Math.min(from, 3) * height + 'px)' });
    else if (at >= first && at < end) {
      const ghost = el('div', { className: 'chat-ghost', text: before.get(removed[0]).textContent, attrs: { 'aria-hidden': 'true' } });
      ghost.style.top = list.offsetTop + at * height - list.scrollTop + 'px';
      list.after(ghost);
      const out = ghost.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateX(-14px)' }], { duration: 110, easing: 'ease-in', fill: 'forwards' });
      out.onfinish = out.oncancel = () => ghost.remove();
    }
  }).observe(list, { childList: true });
}
for (const id of ['chats-list', 'assistant-chats-list']) watchList(document.getElementById(id));

// The width changes at once and the page slides after it. Animating the width
// would lay out the whole chat again in every frame.
let left = null;
const toggles = event => event.target.closest?.('[data-action="toggle-sidebar"]') && document.querySelector('.main');
window.addEventListener('click', event => { left = still() ? null : toggles(event)?.offsetLeft ?? null; }, true);
window.addEventListener('click', event => { // after the page has handled the click
  const main = left === null ? null : toggles(event), delta = main ? left - main.offsetLeft : 0;
  if (delta) main.animate([{ transform: 'translateX(' + delta + 'px)' }, {}], { duration: 180, easing: EASE });
});

/* ---------- dialogs ---------- */

// Open from the side of the button that was just pressed.
document.addEventListener('beforetoggle', event => {
  const dialog = event.target;
  if (dialog.nodeName !== 'DIALOG' || event.newState !== 'open') return;
  const recent = press && performance.now() - press.timeStamp < 1000;
  const toward = (value, size) => Math.round((value / size - .5) * 28) + 'px';
  dialog.style.setProperty('--from-x', recent ? toward(press.clientX, innerWidth) : '0px');
  dialog.style.setProperty('--from-y', recent ? toward(press.clientY, innerHeight) : '8px');
}, true);
