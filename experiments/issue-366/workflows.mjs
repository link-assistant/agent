// Cross-check the text-based template gate checker, including YAML flow lists.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { YAML } from 'bun';

console.log(
  'project\tworkflow\tevents\tjobs\tmissing_from_gate\tmissing_timeout'
);
for (const project of ['agent', 'js', 'rust', 'python']) {
  const root = project === 'agent' ? '.' : join(process.argv[2], project);
  const dir = join(root, '.github/workflows');
  for (const file of readdirSync(dir)
    .sort()
    .filter((name) => /\.ya?ml$/.test(name))) {
    const workflow = YAML.parse(readFileSync(join(dir, file), 'utf8'));
    const jobs = Object.keys(workflow.jobs);
    const gate = workflow.jobs['pipeline-status'];
    const needs = new Set([gate?.needs ?? []].flat());
    const missing = jobs.filter(
      (job) => job !== 'pipeline-status' && !needs.has(job)
    );
    const unbounded = jobs.filter(
      (job) =>
        !workflow.jobs[job].uses && !workflow.jobs[job]['timeout-minutes']
    );
    console.log(
      [
        project,
        file,
        Object.keys(workflow.on),
        jobs,
        missing.join(',') || '-',
        unbounded.join(',') || '-',
      ].join('\t')
    );
    if (project === 'agent' && (missing.length || unbounded.length))
      process.exitCode = 1;
  }
}
