// Every keyboard shortcut of Jarvis, shown in Settings > Shortcuts. Add a new
// one here when you build it: [what it does, [keys], ...more key choices].
export const SHORTCUTS = [
  { group: 'Everywhere', items: [
    ['Open settings', ['Ctrl', ',']],
    ['Choose a model', ['Ctrl', "'"]],
    ['Search everything', ['Ctrl', 'K']],
    ['New chat', ['Ctrl', 'N']],
    ['Show or hide the sidebar', ['Ctrl', 'B']],
    ['Show this list', ['Ctrl', '/']],
    ['Close a menu or window', ['Esc']]
  ] },
  { group: 'Message box', items: [
    ['Send the message', ['Enter']],
    ['Queue it while a reply runs', ['Enter']],
    ['Start a new line', ['Shift', 'Enter']],
    ['Bring back your last message', ['↑']],
    ['Stop the reply', ['Esc', 'Esc']],
    ['Show the slash commands', ['/']]
  ] },
  { group: 'Model picker', items: [
    ['Move through the list', ['↑'], ['↓']],
    ['Use the marked model', ['Enter']],
    ['Add or remove a favourite', ['Ctrl', 'F']]
  ] },
  { group: 'In-app browser', items: [
    ['Find on the page', ['Ctrl', 'F']],
    ['Next match', ['Enter']],
    ['Previous match', ['Shift', 'Enter']]
  ] }
];
