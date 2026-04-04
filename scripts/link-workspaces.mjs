import { mkdir, rm, symlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const targetDir = resolve(root, 'node_modules/@liulanqi');
const packageNames = [
  'shared',
  'logger',
  'config',
  'planner',
  'llm-core',
  'browser-runtime',
  'db',
  'task-engine'
];

await mkdir(targetDir, { recursive: true });
for (const pkg of packageNames) {
  const linkPath = resolve(targetDir, pkg);
  const packagePath = resolve(root, `packages/${pkg}`);
  await rm(linkPath, { recursive: true, force: true });
  await symlink(packagePath, linkPath, 'dir');
}

console.log('linked local workspaces into node_modules/@liulanqi');
