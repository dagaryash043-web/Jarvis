import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export function dynamicActions() {
  const folder = new URL('./public/', import.meta.url);
  const actions = new Set();
  for (const name of fs.readdirSync(folder, { recursive: true }).map(String).filter(file => file.endsWith('.js'))) {
    const source = fs.readFileSync(new URL(name.replaceAll('\\', '/'), folder), 'utf8');
    for (const match of source.matchAll(/(?:\b(?:button|iconButton)\(\s*|dataset\.action\s*=\s*)['"]([^'"]+)['"]/g)) {
      actions.add(match[1]);
    }
  }
  return actions;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const actions = dynamicActions();
  console.log([...actions].sort().join('\n'));
  console.log('Total dynamic actions:', actions.size);
}
