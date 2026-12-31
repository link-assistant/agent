// Adapted from link-foundation/js-ai-driven-development-pipeline-template (f9bf9e0).
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Quote newlines and escape modern and legacy workflow command delimiters.
const quote = (value) =>
  JSON.stringify(String(value))
    .replaceAll('::', '\\u003a\\u003a')
    .replaceAll('##[', '##\\u005b');

function reportsIn(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name);
    return entry.isDirectory()
      ? reportsIn(file)
      : entry.isFile() && /\.sarif(?:\.json)?$/.test(entry.name)
        ? [file]
        : [];
  });
}

function describeNotification(notification) {
  const descriptor =
    notification?.descriptor?.id ??
    notification?.associatedRule?.id ??
    'unknown diagnostic';
  const locations = Array.isArray(notification?.locations)
    ? notification.locations
        .map((location) => {
          const physical = location?.physicalLocation;
          return `${physical?.artifactLocation?.uri ?? 'unknown location'}:${physical?.region?.startLine ?? '?'}`;
        })
        .join(', ')
    : '';
  return `${descriptor} ${locations}`;
}

function validNotification(notification, message, level) {
  return (
    notification &&
    !Array.isArray(notification) &&
    typeof notification === 'object' &&
    typeof message === 'string' &&
    ['error', 'warning', 'note', 'none'].includes(level)
  );
}

function invocationDiagnostics(invocation, file, runIndex) {
  const failures = [];
  for (const key of [
    'toolExecutionNotifications',
    'toolConfigurationNotifications',
  ]) {
    const notifications = invocation[key];
    if (notifications === undefined) {
      continue;
    }
    if (!Array.isArray(notifications)) {
      failures.push(`${file} run ${runIndex}: malformed ${key}`);
      continue;
    }
    for (const notification of notifications) {
      const level = notification?.level ?? 'warning';
      const message =
        notification?.message?.text ?? notification?.message?.markdown;
      if (!validNotification(notification, message, level)) {
        failures.push(`${file} run ${runIndex}: malformed ${key} notification`);
      } else if (level === 'error' || level === 'warning') {
        failures.push(
          `${file} run ${runIndex}: ${key} ${describeNotification(notification)} [${level}] ${message}`
        );
      }
    }
  }
  return failures;
}

function describeFinding({ rule, path, line, hash, level, message }) {
  return `${rule ?? 'unknown rule'} at ${path ?? 'unknown path'}:${line} (primaryLocationLineHash ${hash ?? 'missing'}) [${level ?? 'unspecified severity'}] ${message?.text ?? 'CodeQL finding'}`;
}

function checkFinding(finding, context) {
  const {
    ruleId: rule,
    locations,
    partialFingerprints,
    level,
    message,
  } = finding ?? {};
  const location = locations?.[0]?.physicalLocation;
  const path = location?.artifactLocation?.uri;
  const line = location?.region?.startLine ?? '?';
  const hash = partialFingerprints?.primaryLocationLineHash;
  return [
    `${context}: ${describeFinding({ rule, path, line, hash, level, message })}`,
  ];
}

function validInvocations(invocations) {
  return (
    Array.isArray(invocations) &&
    invocations.every((invocation) => invocation?.executionSuccessful === true)
  );
}

function checkRun(run, index, file) {
  const { tool, results, invocations = [] } = run ?? {};
  const name = tool?.driver?.name;
  if (
    typeof name !== 'string' ||
    name.trim() !== 'CodeQL' ||
    !Array.isArray(results) ||
    !validInvocations(invocations)
  ) {
    throw new Error(
      `Invalid results/tool or unsuccessful invocation in run ${index}`
    );
  }
  return [
    ...invocations.flatMap((invocation) =>
      invocationDiagnostics(invocation, file, index)
    ),
    ...results.flatMap((finding) =>
      checkFinding(finding, `${file} run ${index}`)
    ),
  ];
}

function checkReport(file) {
  const report = JSON.parse(readFileSync(file, 'utf8'));
  if (
    report?.version !== '2.1.0' ||
    !Array.isArray(report.runs) ||
    !report.runs.length
  ) {
    throw new Error('Invalid SARIF version or missing runs');
  }
  return report.runs.flatMap((run, index) => {
    try {
      return checkRun(run, index, file);
    } catch (error) {
      return [`${file}: ${error.message}`];
    }
  });
}

export function checkCodeqlResults(directory, log = console.error) {
  const files = reportsIn(directory);
  if (!files.length) {
    throw new Error(`Missing CodeQL SARIF reports: ${directory}`);
  }
  const failures = files.flatMap(checkReport);
  for (const failure of failures) {
    log(quote(failure));
  }
  if (failures.length) {
    throw new Error(
      `CodeQL reported ${failures.length} finding(s) or diagnostics`
    );
  }
  return files.length;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  console.log(
    `Verified ${checkCodeqlResults(process.argv[2])} clean CodeQL reports`
  );
}
