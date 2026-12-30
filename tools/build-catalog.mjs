// Builds server/catalog.json.gz from https://models.dev (MIT licence).
//   node tools/build-catalog.mjs <cache folder>
// The folder keeps the download, so a second run does not fetch anything.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DOMParser } from '@xmldom/xmldom';
import { trimCatalog } from '../server/catalog.js';

const cache = path.resolve(process.argv[2] || '.catalog-cache');
const target = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'catalog.json.gz');
const headers = { 'User-Agent': 'generic-client' };
await fs.mkdir(path.join(cache, 'logos'), { recursive: true });
async function get(file, url) {
  const saved = path.join(cache, file);
  try { return await fs.readFile(saved, 'utf8'); } catch { /* not fetched yet */ }
  const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(url + ' returned HTTP ' + response.status);
  if (response.headers.get('etag')) await fs.writeFile(saved + '.etag', response.headers.get('etag'));
  const body = await response.text();
  await fs.writeFile(saved, body);
  return body;
}

// Logos become plain one-colour shapes: only these tags and attributes stay.
const SHAPES = { g: [], path: ['d'], circle: ['cx', 'cy', 'r'], ellipse: ['cx', 'cy', 'rx', 'ry'], rect: ['x', 'y', 'width', 'height', 'rx', 'ry'], line: ['x1', 'y1', 'x2', 'y2'], polygon: ['points'], polyline: ['points'] };
const PAINT = ['fill', 'stroke'];
const LOOK = ['transform', 'opacity', 'fill-opacity', 'stroke-opacity', 'fill-rule', 'clip-rule', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit'];
const SAFE = /^[\w\s.,()+-]*$/;
function look(node) {
  const style = Object.fromEntries((node.getAttribute('style') || '').split(';').map(part => part.split(':').map(word => word.trim())).filter(pair => pair.length === 2));
  const value = name => style[name] ?? node.getAttribute(name);
  let out = '';
  for (const name of PAINT) if (value(name)) out += ' ' + name + '="' + (value(name) === 'none' || value(name) === 'transparent' ? 'none' : 'currentColor') + '"';
  for (const name of LOOK) if (value(name) && SAFE.test(value(name))) out += ' ' + name + '="' + value(name) + '"';
  return out;
}
export function cleanLogo(source) {
  let root;
  try { root = new DOMParser({ onError() {} }).parseFromString(source, 'image/svg+xml').documentElement; } catch { return ''; }
  if (root?.localName !== 'svg') return '';
  const box = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const size = box.length === 4 && box.every(Number.isFinite) ? box : [0, 0, parseFloat(root.getAttribute('width')) || 24, parseFloat(root.getAttribute('height')) || 24];
  const drawn = [];
  const walk = node => {
    let out = '';
    for (const child of Array.from(node.childNodes)) {
      const names = child.nodeType === 1 && Object.hasOwn(SHAPES, child.localName) && SHAPES[child.localName];
      if (!names) continue;
      const own = names.filter(name => child.getAttribute(name) && SAFE.test(child.getAttribute(name))).map(name => ' ' + name + '="' + child.getAttribute(name).replace(/\s+/g, ' ').trim() + '"').join('');
      if (child.localName === 'g') { const inner = walk(child); if (inner) out += '<g' + look(child) + '>' + inner + '</g>'; continue; }
      if (!own) continue;
      const shape = '<' + child.localName + own + look(child) + '/>';
      // A filled tile behind the logo would hide it when used as a mask.
      const tile = child.localName === 'rect' ? parseFloat(child.getAttribute('width')) >= size[2] * 0.95 && parseFloat(child.getAttribute('height')) >= size[3] * 0.95 || child.getAttribute('width') === '100%'
        : child.localName === 'path' && /^M\s*0[\s,]+0\s*h\s*([\d.]+)\s*v\s*([\d.]+)\s*H\s*0\s*[Vz]/i.test(child.getAttribute('d'));
      drawn.push({ shape, tile: tile && child.getAttribute('fill') !== 'none' });
      out += shape;
    }
    return out;
  };
  let body = walk(root);
  const tiles = drawn.filter(item => item.tile);
  if (tiles.length < drawn.length) for (const { shape } of tiles) body = body.replace(shape, '');
  if (!body || body.length > 24000) return '';
  const fill = root.getAttribute('fill') === 'none' ? 'none' : 'currentColor';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + size.join(' ') + '" fill="' + fill + '"' + look(root).replace(/ fill="[^"]*"/, '') + '>' + body + '</svg>';
}

const raw = JSON.parse(await get('api.json', 'https://models.dev/api.json'));
const providers = trimCatalog(raw, { localApi: true });
// These become a plain square or an empty picture without their colours.
const BLANK = new Set(['impossibl', 'mallard', 'amd-tokenlab', 'kenari', '302ai']);
const standard = cleanLogo(await get('logos/jarvis-unknown-id.svg', 'https://models.dev/logos/jarvis-unknown-id.svg'));
const logos = { shapes: { default: standard }, providers: {} }, plain = [];
for (const { id } of providers) {
  const logo = cleanLogo(await get('logos/' + id + '.svg', 'https://models.dev/logos/' + id + '.svg'));
  if (!logo || logo === standard || BLANK.has(id)) { plain.push(id); continue; }
  const name = createHash('sha256').update(logo).digest('hex').slice(0, 12);
  logos.shapes[name] = logo;
  logos.providers[id] = name;
}
logos.providers.ollama = logos.providers['ollama-cloud'];
const stamp = (await fs.stat(path.join(cache, 'api.json'))).mtime.toISOString();
const etag = await fs.readFile(path.join(cache, 'api.json.etag'), 'utf8').catch(() => '');
const bytes = gzipSync(JSON.stringify({ source: 'https://models.dev', licence: 'MIT License, Copyright (c) 2025 models.dev', updatedAt: stamp, etag: etag.trim(), providers, logos }), { level: 9 });
await fs.writeFile(target, bytes);
console.log(providers.length + ' of ' + Object.keys(raw).length + ' providers, ' + providers.reduce((sum, item) => sum + item.models.length, 0) + ' models, ' + Object.keys(logos.providers).length + ' logos, ' + Math.round(bytes.length / 1024) + ' KB');
console.log('Standard logo: ' + plain.join(', '));
