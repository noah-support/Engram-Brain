// Copies the template for a new connector. Run with: pnpm new-connector <name>
import { cp, readFile, writeFile } from 'node:fs/promises';

const name = process.argv[2] ?? '';
if (!/^[a-z][a-z0-9-]{1,30}$/.test(name)) {
  console.error('Give a name in small letters, such as: pnpm new-connector trello');
  process.exit(1);
}
const folder = new URL(`../connectors/${name}/`, import.meta.url);
await cp(new URL('../connectors/example/', import.meta.url), folder, {
  recursive: true,
  errorOnExist: true,
  force: false,
  filter: (path) => !path.includes('node_modules'),
});
const swap = async (file: string, from: string | RegExp, to: string) => {
  const url = new URL(file, folder);
  await writeFile(url, (await readFile(url, 'utf8')).replace(from, to));
};
await swap('package.json', 'connector-example', `connector-${name}`);
await swap('src/index.ts', "system: 'example'", `system: '${name}'`);
await swap('src/index.ts', /^\/\/ The template[\s\S]*?\nimport/, 'import');
const sheet = new URL(`../docs/connectors/${name}.md`, import.meta.url);
await cp(new URL('../docs/connectors/SHEET-TEMPLATE.md', import.meta.url), sheet, {
  errorOnExist: false,
  force: false,
});
console.log(`Made connectors/${name} and docs/connectors/${name}.md. Next:
  pnpm install
  pnpm vitest run tests/connectors
Then follow docs/connectors/BUILDING.md from step 4.`);
