import dns from 'node:dns/promises';
import net from 'node:net';

export class SearchError extends Error {
  constructor(message, { status = 502 } = {}) {
    super(message);
    this.name = 'SearchError';
    this.status = status;
    this.expose = true;
  }
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Sandbox/1.0 Safari/537.36';

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '...',
  mdash: '-',
  ndash: '-',
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  trade: 'TM',
  copy: '(c)',
  reg: '(R)'
};

export function decodeEntities(value) {
  return String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return Object.hasOwn(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : match;
  });
}

export function stripHtml(value) {
  return decodeEntities(
    String(value ?? '')
      .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function normaliseResultUrl(href) {
  let value = decodeEntities(String(href || '').trim());
  if (!value) return '';
  if (value.startsWith('//')) value = 'https:' + value;
  try {
    const url = new URL(value, 'https://duckduckgo.com');
    if (/(^|\.)duckduckgo\.com$/i.test(url.hostname) && url.pathname.startsWith('/l/')) {
      const target = url.searchParams.get('uddg');
      if (target) return target;
    }
    if (/(^|\.)bing\.com$/i.test(url.hostname) && url.pathname.startsWith('/ck/a')) {
      const encoded = url.searchParams.get('u');
      if (encoded) {
        const raw = encoded.startsWith('a1') ? encoded.slice(2) : encoded;
        try {
          return Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        } catch {
          // Fall through to the original URL when the Bing wrapper cannot be decoded.
        }
      }
    }
    if (!/^https?:$/i.test(url.protocol)) return '';
    return url.href;
  } catch {
    return '';
  }
}

export function dedupeResults(results, limit = 5) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(results) ? results : []) {
    if (!item || typeof item !== 'object') continue;
    const url = normaliseResultUrl(item.url || item.link || item.href);
    const title = stripHtml(item.title || item.name || '').slice(0, 220);
    const snippet = stripHtml(item.snippet || item.description || item.body || item.text || '').slice(0, 500);
    if (!url || !title) continue;
    let key = url;
    try {
      const parsed = new URL(url);
      parsed.hash = '';
      key = parsed.href;
    } catch {
      // Keep raw key.
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title, url, snippet });
    if (out.length >= limit) break;
  }
  return out;
}

export function parseDuckDuckGoHtml(html, limit = 5) {
  const text = String(html || '');
  const results = [];
  const linkRe = /<a\b([^>]*\bclass=["'][^"']*result__a[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRe.exec(text))) {
    const attrs = match[1];
    const hrefMatch = attrs.match(/\bhref=["']([^"']+)["']/i);
    const url = normaliseResultUrl(hrefMatch?.[1] || '');
    const title = stripHtml(match[2]);
    const tail = text.slice(match.index, match.index + 4000);
    const snippetMatch = tail.match(/class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/i);
    const snippet = snippetMatch ? stripHtml(snippetMatch[1]) : '';
    if (url && title) results.push({ title, url, snippet });
  }
  return dedupeResults(results, limit);
}

export function parseDuckDuckGoLite(html, limit = 5) {
  const text = String(html || '');
  const results = [];
  const linkRe = /<a\b([^>]*\bclass=["'][^"']*result-link[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRe.exec(text))) {
    const hrefMatch = match[1].match(/\bhref=["']([^"']+)["']/i);
    const url = normaliseResultUrl(hrefMatch?.[1] || '');
    const title = stripHtml(match[2]);
    const tail = text.slice(match.index, match.index + 5000);
    const snippetMatch = tail.match(/class=["'][^"']*result-snippet[^"']*["'][^>]*>([\s\S]*?)<\/td>/i);
    const snippet = snippetMatch ? stripHtml(snippetMatch[1]) : '';
    if (url && title) results.push({ title, url, snippet });
  }
  return dedupeResults(results, limit);
}

export function parseBingHtml(html, limit = 5) {
  const text = String(html || '');
  const results = [];
  const blocks = text.split(/<li\b[^>]*class=["'][^"']*\bb_algo\b[^"']*["'][^>]*>/i);
  for (let index = 1; index < blocks.length; index++) {
    const block = blocks[index].slice(0, 6000);
    const link = block.match(/<h2[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    if (!link) continue;
    const hrefMatch = link[1].match(/\bhref=["']([^"']+)["']/i);
    const url = normaliseResultUrl(hrefMatch?.[1] || '');
    const title = stripHtml(link[2]);
    const snippetMatch = block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = snippetMatch ? stripHtml(snippetMatch[1]) : '';
    if (url && title) results.push({ title, url, snippet });
  }
  return dedupeResults(results, limit);
}

export function parseGenericHtml(html, limit = 5) {
  return dedupeResults(
    [...parseDuckDuckGoHtml(html, limit), ...parseDuckDuckGoLite(html, limit), ...parseBingHtml(html, limit)],
    limit
  );
}

async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = 12000, signal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  return fetchImpl(url, { redirect: 'follow', ...options, signal: combined });
}

async function searchCustomEndpoint(query, limit, fetchImpl, signal) {
  const template = process.env.JARVIS_SEARCH_URL;
  if (!template) return null;
  let url;
  if (template.includes('{query}')) url = template.replaceAll('{query}', encodeURIComponent(query));
  else url = template + (template.includes('?') ? '&' : '?') + 'q=' + encodeURIComponent(query);
  let response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      url,
      { headers: { Accept: 'application/json, text/html;q=0.9', 'User-Agent': UA } },
      10000,
      signal
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new SearchError('Online search endpoint could not be reached.');
  }
  if (!response.ok) throw new SearchError('Online search returned HTTP ' + response.status + '.');
  const contentType = response.headers.get('content-type') || '';
  const body = await response.text();
  if (contentType.includes('json') || /^\s*[[{]/.test(body)) {
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      throw new SearchError('Online search returned invalid JSON.');
    }
    const raw = Array.isArray(data)
      ? data
      : Array.isArray(data?.results)
        ? data.results
        : Array.isArray(data?.items)
          ? data.items
          : Array.isArray(data?.data)
            ? data.data
            : [];
    const results = dedupeResults(
      raw.map((item) => ({
        title: item?.title ?? item?.name ?? '',
        url: item?.url ?? item?.link ?? item?.href ?? '',
        snippet: item?.snippet ?? item?.description ?? item?.body ?? ''
      })),
      limit
    );
    if (!results.length) throw new SearchError('Online search returned no results for that query.');
    return results;
  }
  const parsed = parseGenericHtml(body, limit);
  if (!parsed.length) throw new SearchError('Online search returned no results for that query.');
  return parsed;
}

/**
 * Search the public web. Uses DuckDuckGo HTML/Lite, falling back to Bing.
 * `JARVIS_SEARCH_URL` can point at a JSON/HTML search proxy (used by tests or self-hosted SearXNG).
 */
export async function searchWeb(query, { limit = 5, fetchImpl = fetch, signal } = {}) {
  const clean = String(query ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) throw new SearchError('Enter something to search for.', { status: 400 });
  if (clean.length > 500) throw new SearchError('Search query is too long.', { status: 400 });
  const max = Math.max(1, Math.min(10, Number(limit) || 5));

  const custom = await searchCustomEndpoint(clean, max, fetchImpl, signal);
  if (custom) return custom;

  const attempts = [
    {
      url: 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(clean),
      parse: parseDuckDuckGoHtml
    },
    {
      url: 'https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(clean),
      parse: parseDuckDuckGoLite
    },
    {
      url: 'https://www.bing.com/search?q=' + encodeURIComponent(clean) + '&setlang=en',
      parse: parseBingHtml
    }
  ];
  let lastError = '';
  for (const attempt of attempts) {
    try {
      const response = await fetchWithTimeout(
        fetchImpl,
        attempt.url,
        {
          headers: {
            'User-Agent': UA,
            Accept: 'text/html,application/xhtml+xml',
            'Accept-Language': 'en-US,en;q=0.9'
          }
        },
        9000,
        signal
      );
      if (!response.ok) {
        lastError = 'HTTP ' + response.status;
        continue;
      }
      const html = await response.text();
      const results = attempt.parse(html, max);
      if (results.length) return results;
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error?.name === 'TimeoutError' ? 'timed out' : 'network error';
    }
  }
  throw new SearchError(
    'Online search could not find results' + (lastError ? ' (' + lastError + ')' : '') + '. Check your connection and try again.'
  );
}

function isPrivateAddress(address) {
  const ip = String(address || '').toLowerCase();
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 192 && b === 0 && parts[2] === 0) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    // Allow native global unicast only. Exclude mapped, transition and local addresses.
    const normalized = new URL('http://[' + ip + ']/').hostname.slice(1,-1);
    return !/^[23][0-9a-f]{3}:/.test(normalized) || /^(?:2001:0?:|2002:)/.test(normalized);
  }
  return true;
}

export async function assertPublicHttpUrl(rawUrl, { lookup = dns.lookup } = {}) {
  let url;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch {
    throw new SearchError('Enter a valid web address.', { status: 400 });
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new SearchError('Only http:// and https:// pages can be read.', { status: 400 });
  }
  if (url.username || url.password) {
    throw new SearchError('Web addresses with usernames or passwords are not allowed.', { status: 400 });
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$/i.test(host) || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new SearchError('Local network addresses cannot be fetched.', { status: 400 });
  }
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new SearchError('Local network addresses cannot be fetched.', { status: 400 });
    return url;
  }
  let addresses;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new SearchError('Could not find that website (' + host + ').');
  }
  const list = Array.isArray(addresses) ? addresses : [addresses];
  if (!list.length || list.some((entry) => isPrivateAddress(entry?.address))) {
    throw new SearchError('Local network addresses cannot be fetched.', { status: 400 });
  }
  return url;
}

export function htmlToText(html, maxChars = 8000, {research=false}={}) {
  const raw = String(html || '');
  const titleMatch = raw.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripHtml(titleMatch[1]).slice(0, 200) : '';
  let text = raw
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|canvas|iframe)\b[\s\S]*?<\/\1>/gi, ' ');
  if (research) {
    // Menus often repeat the exact query terms. Prefer the actual article,
    // while keeping a fallback for pages without a useful main region.
    const main=text.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1];
    const body=main && stripHtml(main).length>=80 ? main : text.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i,' ');
    const focused=body.replace(/<(nav|aside|footer)\b[^>]*>[\s\S]*?<\/\1>/gi,' ');
    text=stripHtml(focused).length?focused:body;
  }
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|main|aside|li|ul|ol|tr|table|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<(p|div|section|article|li|tr|h[1-6]|blockquote|pre)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  text = decodeEntities(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length > maxChars) text = text.slice(0, maxChars).trimEnd() + '\n[...]';
  return { title, text };
}

export async function fetchWebPage(rawUrl, { maxChars = 8000, fetchImpl = fetch, signal, lookup, research=false } = {}) {
  const guarded = process.env.JARVIS_SEARCH_ALLOW_PRIVATE !== '1';
  let url = guarded ? await assertPublicHttpUrl(rawUrl, lookup ? { lookup } : undefined) : (() => {
    try {
      const parsed = new URL(String(rawUrl || '').trim());
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('bad');
      return parsed;
    } catch {
      throw new SearchError('Enter a valid web address.', { status: 400 });
    }
  })();
  let response;
  try {
    const deadline = AbortSignal.timeout(15000);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    for (let redirects = 0; ; redirects++) {
      response = await fetchImpl(url.href, {
        signal: combined,
        redirect: 'manual',
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en-US,en;q=0.9'
        }
      });
      if (![301,302,303,307,308].includes(response.status)) break;
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || redirects >= 5) throw new SearchError('The website returned an invalid redirect or too many redirects.');
      const next = new URL(location, url);
      url = guarded ? await assertPublicHttpUrl(next.href, { lookup }) : next;
      if (!['http:', 'https:'].includes(url.protocol)) throw new SearchError('Unsupported redirect.');
    }
  } catch (error) {
    if (signal?.aborted || error instanceof SearchError) throw error;
    throw new SearchError('Could not load that web page. Check the address and your connection.');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(()=>{});
    throw new SearchError('That web page returned HTTP ' + response.status + '.');
  }
  if (guarded && response.url && response.url !== url.href) {
    await assertPublicHttpUrl(response.url, lookup ? { lookup } : undefined).catch(() => {
      throw new SearchError('The page redirected to a local network address.', { status: 400 });
    });
  }
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const pdf=research && contentType.split(';')[0].trim()==='application/pdf';
  if (!pdf && contentType && !/text\/|html|xml|json/.test(contentType)) {
    await response.body?.cancel().catch(()=>{});
    throw new SearchError('That address is not a readable web page (' + contentType.split(';')[0] + ').', { status: 400 });
  }
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of response.body || []) {
      total += chunk.length;
      if (total > 5 * 1024 ** 2) throw new SearchError('Web page exceeds the 5 MiB reading limit.');
      chunks.push(chunk);
    }
  } catch(error) {
    if (signal?.aborted || error instanceof SearchError) throw error;
    throw new SearchError('The connection ended before the page could be read.');
  }
  const max = Math.max(500, Math.min(research?80000:40000, Number(maxChars) || 8000));
  if (pdf) {
    try {
      const {documentText}=await import('./documents.js');
      const text=await documentText('source.pdf',Buffer.concat(chunks),{signal});
      return {url:response.url||url.href,title:'PDF · '+url.hostname,text:text.slice(0,max)};
    } catch {
      signal?.throwIfAborted();
      throw new SearchError('Cannot read this PDF. Use an unlocked, searchable PDF under 80,000 characters.');
    }
  }
  const body = Buffer.concat(chunks).toString('utf8');
  if (contentType.includes('json') || contentType.startsWith('text/plain')) {
    return { url: response.url || url.href, title: '', text: body.slice(0, max).trim() };
  }
  const { title, text } = htmlToText(body, max,{research});
  return { url: response.url || url.href, title, text };
}

export function formatSearchResults(results, query = '') {
  if (!results?.length) return 'No results found.';
  const lines = ['### Search results' + (query ? ' for "' + query + '"' : '')];
  results.forEach((result, index) => {
    lines.push('');
    lines.push(index + 1 + '. [' + result.title + '](' + result.url + ')');
    if (result.snippet) lines.push('   ' + result.snippet);
  });
  return lines.join('\n');
}

export function extractUrls(text) {
  const matches = String(text || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
  return [...new Set(matches.map((url) => url.replace(/[.,;:!?]+$/, '')))].slice(0, 6);
}
