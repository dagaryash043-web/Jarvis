import { el, button } from './ui.js';

// "Recent folders" in the Folder panel. The desktop program keeps the list and
// opens a folder by its ID, so this page never sends a path.
export function createRecentFolders({ state }) {
  const desktop = window.jarvisDesktop;
  const section = document.getElementById('recent-folders');
  const list = document.getElementById('recent-folder-list');
  let request = 0;

  function row({ id, name, path, available }) {
    return el('li', { className: 'recent-folder' }, [
      button('open-recent-folder', {
        className: 'secondary-button recent-folder-open', dataset: { id }, disabled: !available, title: path,
        children: [el('strong', { text: name }), el('span', { text: available ? path : 'Not available · ' + path })]
      }),
      button('forget-folder', { className: 'ghost-button small-button', label: 'Remove', ariaLabel: 'Remove ' + name + ' from recent folders', dataset: { id } })
    ]);
  }

  async function renderRecent() {
    if (!desktop?.recentFolders) return;
    const seq = ++request;
    const folders = await desktop.recentFolders().catch(() => []);
    if (seq !== request) return;
    const others = folders.filter(folder => folder.path !== state.codeFolder?.path);
    section.hidden = !others.length;
    list.replaceChildren(...others.map(row));
  }

  // Only removes the entry. The folder and its files stay as they are.
  async function forgetFolder(id) {
    await desktop.forgetFolder(id);
    await renderRecent();
    (list.querySelector('button:not(:disabled)') || document.querySelector('#folder-dialog [data-action="choose-folder"]')).focus();
  }

  return { renderRecent, forgetFolder };
}
