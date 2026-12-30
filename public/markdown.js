import { marked } from '/vendor/marked.js';
import DOMPurify from '/vendor/dompurify.js';
import { button } from './ui.js';

marked.setOptions({ gfm: true, breaks: true });

const FORBID_TAGS = [
  'style', 'script', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'select', 'option',
  'button', 'svg', 'math', 'link', 'meta', 'base', 'img', 'video', 'audio', 'source', 'track', 'canvas'
];

const FORBID_ATTR = ['style', 'id', 'name', 'tabindex', 'autofocus', 'contenteditable', 'formaction', 'srcset', 'poster'];

function languageLabel(code) {
  const match = /(?:^|\s)language-([\w+#.-]+)/.exec(code?.className || '');
  return match ? match[1] : 'code';
}

/**
 * Parse Markdown and sanitise it with DOMPurify. Returns a DocumentFragment.
 * Code blocks get a header with a working Copy button (data-action="copy-code").
 */
export function renderMarkdown(source) {
  const raw = typeof source === 'string' ? source : String(source ?? '');
  let html = '';
  try {
    html = marked.parse(raw, { async: false, gfm: true, breaks: true });
  } catch {
    const pre = document.createElement('pre');
    pre.textContent = raw;
    html = pre.outerHTML;
  }
  const clean = DOMPurify.sanitize(html, {
    FORBID_TAGS,
    FORBID_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false
  });
  const template = document.createElement('template');
  template.innerHTML = clean;

  for (const anchor of template.content.querySelectorAll('a')) {
    const href = anchor.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href)) {
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
    } else if (/^\s*javascript:/i.test(href)) {
      anchor.removeAttribute('href');
    }
  }

  for (const table of template.content.querySelectorAll('table')) {
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    table.replaceWith(wrap);
    wrap.append(table);
  }

  for (const pre of [...template.content.querySelectorAll('pre')]) {
    const code = pre.querySelector('code');
    if (!code) continue;
    const block = document.createElement('div');
    block.className = 'code-block';
    const head = document.createElement('div');
    head.className = 'code-head';
    const lang = document.createElement('span');
    lang.className = 'code-lang';
    lang.textContent = languageLabel(code);
    const copy = button('copy-code', {
      className: 'code-copy',
      label: 'Copy',
      ariaLabel: 'Copy code block',
      title: 'Copy code'
    });
    head.append(lang, copy);
    pre.replaceWith(block);
    block.append(head, pre);
  }

  return template.content;
}

export function setMarkdown(container, source) {
  container.replaceChildren(renderMarkdown(source));
}

export function setPlainText(container, text) {
  container.replaceChildren();
  const span = document.createElement('span');
  span.className = 'plain-text';
  span.textContent = text;
  container.append(span);
}
