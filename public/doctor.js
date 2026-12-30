import { el } from './ui.js';

const STATE = { ok: 'OK', fix: 'Needs attention', optional: 'Optional' };

// The check list behind /debug. The server writes every text without private
// data, so the copied report is exactly what the owner sees.
export function createDoctor({ api, setStatus }) {
  const list = document.getElementById('doctor-list');
  const status = document.getElementById('doctor-status');
  let request = 0, report = '';

  async function runDoctor() {
    const seq = ++request;
    setStatus(status, 'Checking. This takes up to five seconds.', 'pending');
    let result;
    try { result = await api('/api/doctor'); }
    catch (error) {
      if (seq === request) setStatus(status, error.message, 'error');
      return;
    }
    if (seq !== request) return;
    const { checks } = result, open = checks.filter(check => check.state === 'fix').length;
    const summary = !open ? 'Everything Jarvis needs works.' : open === 1 ? 'One thing needs attention.' : open + ' things need attention.';
    // What needs attention comes first.
    const order = ['fix', 'ok', 'optional'];
    const rows = checks.toSorted((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
    list.replaceChildren(...rows.map(({ label, state, text, todo }) => el('li', { className: 'doctor-check is-' + state }, [
      el('strong', { text: label }), el('span', { className: 'doctor-state', text: STATE[state] }),
      el('p', { text: [text, todo].filter(Boolean).join(' ') })
    ])));
    setStatus(status, summary, open ? '' : 'success');
    const { electron } = window.jarvisDesktop?.versions || {};
    report = ['Jarvis check · ' + new Date(result.checkedAt).toLocaleString(), result.system + (electron ? ' · Electron ' + electron : ''), summary, '',
      ...rows.map(({ label, state, text, todo }) => '[' + STATE[state] + '] ' + label + ': ' + [text, todo].filter(Boolean).join(' '))].join('\n');
  }

  return { runDoctor, doctorReport: () => report };
}
