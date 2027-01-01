#!/usr/bin/env node

/**
 * Publish the Rust crate to crates.io with verification.
 *
 * Usage: node scripts/publish-to-crates.mjs [--should-pull] [--rust-root <path>]
 *
 * Prefer a fresh GitHub OIDC credential. Only a definite authentication
 * rejection permits another upload with CARGO_REGISTRY_TOKEN or CARGO_TOKEN.
 * Accepted uploads and version conflicts go straight to registry polling.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { classifyCargoPublish } from './cargo-publish-result.mjs';
import { withCratesCredential } from './crates-auth.mjs';
import { isCrateVersionPublished } from './crates-registry.mjs';
import { publishWithRetry } from './publish-retry.mjs';
import { syncReleaseCheckout } from './release-safety.mjs';
import { readCrateInfo } from './rust-package-info.mjs';
import { getRustRoot, parseRustRootConfig } from './rust-paths.mjs';

// crates.io index propagation is slower than npm's, so verification starts
// later and is given more attempts.
const VERIFY_OPTIONS = {
  attempts: 8,
  initialDelay: 10000,
  maxDelay: 30000,
};

const args = process.argv.slice(2);
const getArg = (name, defaultValue) => {
  const index = args.indexOf(`--${name}`);
  if (name === 'should-pull') {
    return index >= 0;
  }
  return index >= 0 && args[index + 1] ? args[index + 1] : defaultValue;
};

function setOutput(key, value) {
  const outputFile = process.env.GITHUB_OUTPUT;
  if (outputFile) {
    appendFileSync(outputFile, `${key}=${value}\n`);
  }
  console.log(`Output: ${key}=${value}`);
}

export function publishCrate({
  rustRoot,
  verify,
  env = process.env,
  fetchFn = fetch,
  run = spawnSync,
  sleepFn,
  log = console.log,
}) {
  return publishWithRetry({
    publish: async () => {
      const result = await withCratesCredential(
        (token) => {
          const cargoEnv = { ...env, CARGO_REGISTRY_TOKEN: token };
          delete cargoEnv.CARGO_TOKEN;
          delete cargoEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
          delete cargoEnv.ACTIONS_ID_TOKEN_REQUEST_URL;
          const { status, stdout, stderr, error, signal } = run(
            'cargo',
            ['publish', '--allow-dirty'],
            {
              cwd: rustRoot,
              encoding: 'utf8',
              env: cargoEnv,
            }
          );
          // An interrupted process or truncated pipe can end in the middle
          // of a diagnostic. Its output cannot prove a credential rejection.
          if (error || signal || typeof status !== 'number') {
            throw new Error(
              'Cargo did not complete. Verify the version on crates.io before rerunning the release.'
            );
          }
          // Classify privately. Cargo diagnostics may contain credentials or
          // workflow commands from build scripts and registry responses.
          return classifyCargoPublish({ code: status, stdout, stderr });
        },
        { env, fetchFn, log }
      );
      log(`crates.io publish credential: ${result.source}`);
      return result;
    },
    verify,
    maxRetries: 1,
    sleepFn,
    log,
    verifyOptions: VERIFY_OPTIONS,
    registryLabel: 'crates.io',
  });
}

async function main() {
  try {
    const shouldPull = getArg('should-pull', false);
    const rustRootConfig = getArg('rust-root', '') || parseRustRootConfig();
    const rustRoot = getRustRoot({
      rustRoot: rustRootConfig || undefined,
      verbose: true,
    });

    if (shouldPull) {
      console.log('Pulling latest changes...');
      syncReleaseCheckout({ rustRoot });
    }

    const { name: crateName, version: currentVersion } = readCrateInfo({
      rustRoot,
    });
    console.log(`Publishing ${crateName}@${currentVersion} to crates.io...`);

    const verify = () => isCrateVersionPublished(crateName, currentVersion);
    if (await verify()) {
      console.log(
        `Version ${currentVersion} is already published on crates.io`
      );
      setOutput('published', 'true');
      setOutput('published_version', currentVersion);
      setOutput('already_published', 'true');
      return;
    }

    const { success, error, publishCommandSucceeded } = await publishCrate({
      rustRoot,
      verify,
    });

    if (success) {
      setOutput('published', 'true');
      setOutput('published_version', currentVersion);
      console.log(`✅ Published ${crateName}@${currentVersion} to crates.io`);
      return;
    }

    // cargo accepted the upload but the crates.io index has not exposed it
    // within the polling window. Failing here would mark a completed release
    // as failed, so the accepted upload is reported as the outcome instead.
    if (error?.verificationFailed && publishCommandSucceeded) {
      console.warn(
        `cargo publish succeeded but ${crateName}@${currentVersion} is not visible on crates.io yet; treating as published.`
      );
      setOutput('published', 'true');
      setOutput('published_version', currentVersion);
      return;
    }

    console.error(`❌ Publish failed: ${error.message}`);
    setOutput('published', 'false');
    process.exit(1);
  } catch (error) {
    console.error('Error:', error.message);
    setOutput('published', 'false');
    process.exit(1);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main();
}
