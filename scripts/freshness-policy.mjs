import { getPrChanges, getPrComparison } from './pr-comparison.mjs';

/** Each dependency check gates PRs that change its inputs, plus periodic audits. */
export function enforceFreshness(
  inputFiles,
  env = process.env,
  getChanges = () => getPrChanges(getPrComparison(env))
) {
  if (env.GITHUB_EVENT_NAME === 'pull_request') {
    return getChanges().some(
      ({ path, oldPath }) =>
        inputFiles.includes(path) || inputFiles.includes(oldPath)
    );
  }
  return !(
    env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/main'
  );
}

export function reportFreshness(
  failures,
  inputFiles,
  env = process.env,
  log = console.error
) {
  if (failures.length === 0) {
    return 0;
  }
  const enforce = enforceFreshness(inputFiles, env);
  const message = failures.join('\n');
  log(
    `${enforce ? '::error::' : '::warning::'}Dependency freshness findings:\n${message}`
  );
  return enforce ? 1 : 0;
}
