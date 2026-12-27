import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

// Resolve upstream once and pin the exact revision in package.json and pnpm-lock.yaml.
const remote = execFileSync('git', ['ls-remote', 'https://github.com/legitminh/keyflow.git', 'HEAD'], { encoding: 'utf8' });
const commit = remote.trim().split(/\s+/)[0];
if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Could not resolve the latest Keyflow commit.');
// Approve only the reviewed, pinned revision so clean installs build the package.
const workspacePath = new URL('../pnpm-workspace.yaml', import.meta.url);
const workspace = readFileSync(workspacePath, 'utf8');
const approval = /^(\s*)"@legitminh\/keyflow@https:\/\/codeload\.github\.com\/legitminh\/keyflow\/tar\.gz\/[a-f0-9]{40}": true$/m;
const current = workspace.match(approval);
if (!current) throw new Error('Could not find the pinned Keyflow build approval in pnpm-workspace.yaml.');
const next = `${current[1]}"@legitminh/keyflow@https://codeload.github.com/legitminh/keyflow/tar.gz/${commit}": true`;
// Keep the old revision approved until pnpm has removed it. Otherwise pnpm reports the removed
// dependency as an ignored build and leaves an interactive approval placeholder in the workspace.
if (current[0] !== next) writeFileSync(workspacePath, workspace.replace(current[0], `${current[0]}\n${next}`));
console.log(`Updating Keyflow to ${commit}`);
try {
  execFileSync('pnpm', ['add', '-w', `@legitminh/keyflow@github:legitminh/keyflow#${commit}`], { stdio: 'inherit' });
  if (current[0] !== next) {
    const updated = readFileSync(workspacePath, 'utf8');
    writeFileSync(workspacePath, updated.replace(`${current[0]}\n`, ''));
  }
} catch (error) {
  writeFileSync(workspacePath, workspace);
  throw error;
}
