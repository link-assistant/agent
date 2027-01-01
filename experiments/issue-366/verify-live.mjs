// Read-only verification for a version being published by main.
// Run with NPM_REGISTRY_DEBUG=1 to capture each HTTP result.
import { isPackageVersionPublished } from '../../scripts/npm-registry.mjs';
import { waitForVersionOnRegistry } from '../../scripts/publish-retry.mjs';

const version = process.argv[2];
if (!version) {
  throw new Error('Usage: node experiments/issue-366/verify-live.mjs VERSION');
}
const log = (message) => console.log(new Date().toISOString(), message);
log(`Checking @link-assistant/agent@${version}`);
const visible = await waitForVersionOnRegistry({
  verify: () =>
    isPackageVersionPublished('@link-assistant/agent', version, { trace: log }),
  log,
});
if (!visible) {
  process.exitCode = 1;
}
