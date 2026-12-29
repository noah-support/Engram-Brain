// Checks that each module only uses what it may use. Run with: pnpm boundaries
import { readdir, readFile } from 'node:fs/promises';

/** Which other modules a module may import. Lower modules never know the higher ones. */
const allowed: Record<string, string[]> = {
  brainstem: [],
  barrier: ['brainstem'],
  'association-cortex': ['brainstem'],
  hippocampus: ['brainstem'],
  senses: ['brainstem', 'connector-kit'],
  orchestrator: ['brainstem'],
  'connector-kit': [],
  recall: ['brainstem'],
};
const problems: string[] = [];
async function files(folder: string): Promise<string[]> {
  const all = await readdir(folder, { recursive: true }).catch(() => [] as string[]);
  return all.filter((f) => /\.tsx?$/.test(f) && !f.includes('node_modules')).map((f) => `${folder}/${f}`);
}
for (const [module, may] of Object.entries(allowed))
  for (const file of await files(`packages/${module}/src`)) {
    const code = await readFile(file, 'utf8');
    for (const [, other, deep] of code.matchAll(/from '@mineness\/([a-z-]+)(\/[^']*)?'/g)) {
      if (!may.includes(other!)) problems.push(`${file} may not use ${other}`);
      if (deep) problems.push(`${file} reaches inside ${other}`);
    }
    for (const [, path] of code.matchAll(/from '(\.\.\/[^']+)'/g))
      if (new URL(path!, `file:///${file}`).pathname.split('/')[2] !== module)
        problems.push(`${file} reaches outside its module: ${path}`);
  }
for (const file of await files('apps/portal/src'))
  if (/from '@mineness\//.test(await readFile(file, 'utf8')))
    problems.push(`${file}: the portal only talks to the web API`);
for (const file of await files('connectors'))
  for (const [, other] of (await readFile(file, 'utf8')).matchAll(/from '@mineness\/([a-z-]+)'/g))
    if (other !== 'connector-kit')
      problems.push(`${file}: a connector may only use the connector kit, not ${other}`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('Every module stays within its boundaries.');
