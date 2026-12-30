/**
 * Small DOM helpers. Every button created in JavaScript goes through
 * button() so it always carries a data-action understood by actions.js.
 */
export function el(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = options.text;
  if (options.html !== undefined) node.innerHTML = options.html;
  if (options.id) node.id = options.id;
  if (options.title) node.title = options.title;
  if (options.type) node.type = options.type;
  if (options.attrs) {
    for (const [name, value] of Object.entries(options.attrs)) {
      if (value === false || value === null || value === undefined) continue;
      node.setAttribute(name, value === true ? '' : String(value));
    }
  }
  if (options.dataset) {
    for (const [name, value] of Object.entries(options.dataset)) {
      if (value !== undefined && value !== null) node.dataset[name] = String(value);
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function button(action, options = {}) {
  if (!action || typeof action !== 'string') throw new Error('Buttons need a data-action');
  const node = el('button', {
    className: options.className || '',
    id: options.id,
    title: options.title,
    type: options.type || 'button',
    dataset: { action, ...(options.dataset || {}) },
    attrs: {
      ...(options.role ? { role: options.role } : {}),
      ...(options.ariaLabel ? { 'aria-label': options.ariaLabel } : {}),
      ...(options.attrs || {})
    }
  });
  if (options.label !== undefined) node.textContent = options.label;
  if (options.html !== undefined) node.innerHTML = options.html;
  if (options.children) {
    for (const child of options.children) node.append(child);
  }
  if (options.disabled === true) node.disabled = true;
  return node;
}

export function iconButton(action, { label, className = '', title, html, dataset } = {}) {
  return button(action, {
    className: 'icon-button ' + className,
    ariaLabel: label,
    title: title || label,
    html,
    dataset
  });
}

export function imgIcon(src, alt = '') {
  const img = document.createElement('img');
  img.src = src;
  img.alt = alt;
  img.width = 28;
  img.height = 28;
  img.loading = 'eager';
  img.decoding = 'async';
  img.draggable = false;
  return img;
}

export function clear(node) {
  node.replaceChildren();
}
