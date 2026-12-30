import { el } from './ui.js';

// One chat as Markdown. Attachments, steps and created files are only named:
// their text can be long or private and stays in Jarvis.
export function chatMarkdown(chat, name = 'Jarvis') {
  const time = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(); };
  const line = text => String(text || '').replace(/\s+/g, ' ').trim();
  const link = ({ title, url }) => '[' + line(title || url).replace(/[[\]\\]/g, '\\$&') + '](<' + url.replace(/[<>\s]/g, encodeURIComponent) + '>)';
  const parts = ['# ' + (line(chat.title) || 'Chat'), '_' + [time(chat.createdAt), chat.messages.length + ' messages'].filter(Boolean).join(' · ') + '_'];
  for (const message of chat.messages) {
    const user = message.role === 'user', model = message.model && message.model !== 'command' ? message.model : '';
    parts.push('## ' + (user ? 'You' : name), '_' + [time(message.createdAt), !user && model, message.stopped && 'Stopped'].filter(Boolean).join(' · ') + '_', message.content.trim());
    // A code block that a stopped reply left open would swallow the rest.
    if ((message.content.match(/^\s*```/gm) || []).length % 2) parts.push('```');
    const named = message.docRefs ? [] : (message.documents || []).map(doc => doc.name);
    const files = (message.artifacts || []).map(file => file.name || file.image).filter(Boolean);
    if (named.length && !message.content.includes('[Attached files:')) parts.push('Attached: ' + named.map(line).join(', '));
    if (files.length) parts.push('Files: ' + files.map(line).join(', '));
    if (message.sources?.length) parts.push('Sources:\n' + message.sources.map((source, i) => (i + 1) + '. ' + link(source)).join('\n'));
  }
  return parts.filter(part => part && part !== '__').join('\n\n') + '\n';
}

export const chatFileName = title => (String(title || '').normalize('NFC').replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim() || 'Jarvis chat') + '.md';

export function downloadText(name, text) {
  const href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  el('a', { attrs: { href, download: name } }).click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}
