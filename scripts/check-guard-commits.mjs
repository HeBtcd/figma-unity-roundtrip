#!/usr/bin/env node
// Ax10: every commit in <base>..HEAD touches only guard files or no guard files. A guard (a law,
// an allowlist, a check, CI, the agent rules) cannot change in the same commit as the code it
// guards, so each guard change is a separate commit the owner reviews on its own.
// Usage: node scripts/check-guard-commits.mjs <base-ref>
// This file is a guard: change it only in a guard-only commit (AGENTS.md "Hard constraints").
import { execFileSync } from 'node:child_process';

export const GUARDS = [
  /^AGENTS\.md$/,
  /^CLAUDE\.md$/,
  /^package\.json$/,
  /^\.github\//,
  /^scripts\//,
  /^core\/guardrails\.test\.mjs$/,
  /^core\/reconcile\.laws\.test\.mjs$/,
  /^unity\/Check~\//,
];
export const isGuard = file => GUARDS.some(re => re.test(file));

const base = process.argv[2];
if (!base) { console.error('usage: node scripts/check-guard-commits.mjs <base-ref>'); process.exit(2); }
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

const commits = git('rev-list', '--no-merges', '--reverse', `${base}..HEAD`).split('\n').filter(Boolean);
let mixed = 0;
for (const sha of commits) {
  const files = git('diff-tree', '--no-commit-id', '--name-only', '-r', sha).split('\n').filter(Boolean);
  const guards = files.filter(isGuard), code = files.filter(f => !isGuard(f));
  if (!guards.length || !code.length) continue;
  mixed++;
  console.error(`${sha.slice(0, 10)} ${git('log', '-1', '--format=%s', sha)}`);
  console.error(`  guards: ${guards.join(', ')}`);
  console.error(`  code:   ${code.join(', ')}`);
}
if (mixed) {
  console.error(`\n${mixed} commit(s) change guards and code together. Split each into a guard-only commit and a code commit (AGENTS.md "Hard constraints").`);
  process.exit(1);
}
console.log(`guard-commits: ${commits.length} commit(s) checked, none mixes guards with code`);
