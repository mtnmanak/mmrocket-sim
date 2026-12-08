import { execFileSync } from 'node:child_process';

export function resolveMatcherCommit(revision) {
  return execFileSync('git', ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`],
    { encoding: 'utf8' }).trim();
}
