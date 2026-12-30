import { launchBrowser } from './browser.js';
import { readSecret, writeSecret } from './secrets.js';
import { HttpError } from './store.js';
import { assertPublicHttpUrl } from './search.js';

// The owner signs in by hand in an ordinary window. Jarvis never sees the
// password. It keeps the resulting session of that one site, encrypted by the
// operating system for this user account.
const FILE = 'browser-signins', LIMIT_MS = 10 * 60 * 1000;
const invalid = message => new HttpError(400, message);
export const siteOf = host => String(host || '').toLowerCase().replace(/^www\./, '');
const belongs = (host, site) => host === site || host.endsWith('.' + site);

// Other sites visited during the sign-in, such as an identity provider, are
// left out. A saved session must not open more than its own site.
export function onlySite(state, site) {
  return {
    cookies: (state.cookies || []).filter(cookie => { const domain = cookie.domain.replace(/^\./, '').toLowerCase(); return belongs(domain, site) || (domain.includes('.') && site.endsWith('.' + domain)); }),
    origins: (state.origins || []).filter(origin => URL.canParse(origin.origin) && belongs(new URL(origin.origin).hostname, site))
  };
}

export class SignIns {
  constructor({ dataDir, protect, launch = () => launchBrowser({ visible: true }), pollMs = 1000, check = assertPublicHttpUrl }) {
    Object.assign(this, { dataDir, protect, launch, pollMs, check });
    this.sites = {};
    this.ready = readSecret(dataDir, FILE, { sites: {} }).then(saved => { this.sites = saved.sites || {}; }).catch(() => {});
  }

  get available() { return Boolean(this.protect?.available()); }
  list() { return Object.entries(this.sites).map(([site, { savedAt }]) => ({ site, savedAt })).sort((a, b) => a.site.localeCompare(b.site)); }
  find(host) { return Object.keys(this.sites).filter(site => belongs(siteOf(host), site)).sort((a, b) => b.length - a.length)[0] || null; }

  state(site) {
    const saved = this.sites[site];
    if (!saved || !this.available) return null;
    try { return JSON.parse(this.protect.decrypt(saved.data)); } catch { throw invalid('The saved sign-in for ' + site + ' cannot be read any more. Sign in again.'); }
  }

  async save() { await writeSecret(this.dataDir, FILE, { sites: this.sites }); }

  async remove(site) {
    if (!Object.hasOwn(this.sites, site)) throw new HttpError(404, 'That saved sign-in no longer exists.');
    delete this.sites[site];
    await this.save();
  }

  async signIn(address, signal) {
    if (!this.available) throw invalid('Saved sign-ins need the Jarvis desktop app, which can encrypt them.');
    const url = await this.check(address), site = siteOf(url.hostname);
    const browser = await this.launch();
    const stop = () => { void browser.close().catch(() => {}); };
    signal?.addEventListener('abort', stop, { once: true });
    let state = null;
    try {
      const context = await browser.newContext({ viewport: null, acceptDownloads: false, permissions: [] });
      const page = await context.newPage();
      await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      const end = Date.now() + LIMIT_MS;
      // Closing the window means done. Keep the last state from before that.
      while (context.pages().length && Date.now() < end) {
        signal?.throwIfAborted();
        const next = await context.storageState().catch(() => null);
        if (next) state = next;
        await new Promise(resolve => setTimeout(resolve, this.pollMs));
      }
      state = await context.storageState().catch(() => null) || state;
    } finally {
      signal?.removeEventListener('abort', stop);
      await browser.close().catch(() => {});
    }
    signal?.throwIfAborted();
    const kept = state && onlySite(state, site);
    if (!kept || (!kept.cookies.length && !kept.origins.length)) throw invalid('No sign-in for ' + site + ' was found. Sign in on the page, wait until it has loaded, then close the window.');
    this.sites[site] = { data: this.protect.encrypt(JSON.stringify(kept)), savedAt: new Date().toISOString() };
    await this.save();
    return site;
  }
}
