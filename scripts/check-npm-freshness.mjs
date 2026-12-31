#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reportFreshness } from './freshness-policy.mjs';

function npm(args) {
  const result = spawnSync('npm', [...args, '--json', '--prefer-online'], {
    encoding: 'utf8',
  });
  if (result.error || result.signal || ![0, 1].includes(result.status)) {
    throw (
      result.error ||
      new Error(
        `npm ${args[0]} failed (${result.signal || result.status}): ${result.stderr}`
      )
    );
  }
  return parseNpmResult(args[0], result);
}

export function parseNpmResult(command, result) {
  const value = JSON.parse(result.stdout);
  if (
    result.status !== 0 &&
    (command !== 'outdated' || !Object.keys(value).length)
  ) {
    throw new Error(`npm ${command} failed: ${result.stderr}`);
  }
  if (value.error) {
    throw new Error(
      `npm ${command} failed: ${value.error.summary || value.error.code}`
    );
  }
  if (
    command === 'outdated' &&
    (!value || typeof value !== 'object' || Array.isArray(value))
  ) {
    throw new Error('Malformed npm outdated response');
  }
  return value;
}

export async function npmFindings(
  manifest,
  outdated,
  latestVersion,
  fetchIssue
) {
  const failures = [];
  for (const [name, versions] of Object.entries(outdated)) {
    // Verify apparent drift against the live tag; stale npm metadata used to
    // report a package already at the latest version as outdated (#337).
    const latest = await latestVersion(name);
    if (typeof latest !== 'string' || !latest) {
      throw new Error(`${name}: invalid latest dist-tag`);
    }
    if (versions.current === latest) {
      continue;
    }
    const issueUrl = manifest.dependencyPins?.[name];
    if (!issueUrl) {
      failures.push({
        name,
        message: `${name}: ${versions.current || 'not installed'} -> ${latest}`,
      });
      continue;
    }
    const match =
      /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)$/.exec(issueUrl);
    if (!match) {
      failures.push({
        name,
        message: `${name}: invalid issue URL ${issueUrl}`,
      });
      continue;
    }
    const response = await fetchIssue(
      `https://api.github.com/repos/${match[1]}/${match[2]}/issues/${match[3]}`
    );
    if (!response.ok) {
      throw new Error(
        `${name}: pin issue verification unavailable (HTTP ${response.status}): ${issueUrl}`
      );
    }
    const issue = await response.json();
    if (issue?.state !== 'open' || issue.pull_request) {
      failures.push({
        name,
        message: `${name}: pin issue is not open: ${issueUrl}`,
      });
    } else {
      console.log(
        `${name}: pinned at ${versions.current}; latest ${latest} (${issueUrl})`
      );
    }
  }
  return failures;
}

export function isInheritedNpmFinding(name, version, manifest, base) {
  const dependencySections = [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ];
  return (
    Boolean(version) &&
    base.lock.packages[`node_modules/${name}`]?.version === version &&
    dependencySections.some((section) => base.manifest[section]?.[name]) &&
    dependencySections.every(
      (section) => base.manifest[section]?.[name] === manifest[section]?.[name]
    ) &&
    base.manifest.dependencyPins?.[name] === manifest.dependencyPins?.[name]
  );
}

function readBaseJson(sha, filename) {
  return JSON.parse(
    execFileSync('git', ['show', `${sha}:js/${filename}`], { encoding: 'utf8' })
  );
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const outdated = npm(['outdated']);
  const findings = await npmFindings(
    manifest,
    outdated,
    (name) => {
      const tag = npm(['view', name, 'dist-tags.latest']);
      return Array.isArray(tag) ? tag.at(-1) : tag;
    },
    (url) =>
      fetch(url, {
        signal: globalThis.AbortSignal.timeout(30000),
        headers: {
          Accept: 'application/vnd.github+json',
          ...(process.env.GITHUB_TOKEN
            ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
            : {}),
        },
      })
  );
  const baseSha = process.env.PR_BASE_SHA;
  const base =
    process.env.GITHUB_EVENT_NAME === 'pull_request' && baseSha
      ? {
          manifest: readBaseJson(baseSha, 'package.json'),
          lock: readBaseJson(baseSha, 'package-lock.json'),
        }
      : undefined;
  const failures = [];
  for (const { name, message } of findings) {
    if (
      base &&
      isInheritedNpmFinding(name, outdated[name].current, manifest, base)
    ) {
      console.error(
        `::warning::Dependency freshness finding inherited from the base branch. ${message}`
      );
    } else {
      failures.push(message);
    }
  }
  process.exitCode = reportFreshness(failures);
  if (findings.length === 0) {
    console.log('All unpinned npm dependencies are current.');
  }
}
