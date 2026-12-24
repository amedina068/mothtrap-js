// CVE-2025-59466: in some versions of Node, an active AsyncLocalStorage turns a
// full stack into the end of the process. When the app makes a promise there,
// Node exits with code 7, and no catch of the app runs. So the SDK activates
// no AsyncLocalStorage on these versions until the app asks for a scope.

import { AsyncLocalStorage } from "node:async_hooks";

// The first corrected version of each line: 20.20.0, 22.22.0, 24.13.0 and 25.3.0.
// The lines 18, 19, 21 and 23 got no correction.
const FIXED: Record<number, number> = { 20: 20, 22: 22, 24: 13, 25: 3 };

// The lowest corrected version for a version with the fault, else undefined.
export function updateFor(version: string): string | undefined {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const fixed = FIXED[major] ?? Number.POSITIVE_INFINITY;
  // A pre-release of the first corrected version can be older than the correction.
  if (major > 25 || minor > fixed || (minor === fixed && !version.includes(".0-")))
    return undefined;
  const line = [20, 22, 24, 25].find((one) => one >= major);
  return `${line}.${FIXED[line as number]}.0`;
}

const { bun, node } = process.versions;
const [major = 0, minor = 0] = (bun ?? "").split(".").map(Number);

// True in Bun before 1.5, which shows no server, no connection and no request to the SDK.
export const BLIND: boolean = bun !== undefined && major === 1 && minor < 5;

// Only the AsyncLocalStorage that uses the async hooks has the fault. It is the
// default before Node 24, and a flag changes it in both directions. Bun does
// not have the fault.
const update = !bun && "_enable" in AsyncLocalStorage.prototype ? updateFor(node) : undefined;

// Why the requests get no automatic scope, and the update that gives it.
export const NO_SCOPE: string | undefined = BLIND
  ? `Bun ${bun} does not show the requests to the SDK. So a request has no scope of its own. For a request, update Bun to 1.5.0 or later`
  : update &&
    `Node ${node} has a fault (CVE-2025-59466) that can stop the app when each request has a scope of its own. So the SDK makes no automatic scope. For a request, update Node to ${update} or later`;
