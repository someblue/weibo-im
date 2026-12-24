import assert from "node:assert/strict";

export const exitMarkers = ["fixture hidden page ready", "fixture mock exited, port still held", "fixture destroyed", "fixture exited"];

export function checkedHostMarkers(result, scenario, action) {
  if (result.error) throw result.error;
  const label = scenario + " " + action;
  const expected = action === "exit" ? exitMarkers : [exitMarkers[0], "fixture quotes passed", ...exitMarkers.slice(2)];
  const markers = result.stderr.split("\n").filter(line => [...exitMarkers, "fixture quotes passed", "fixture quotes failed"].includes(line));
  assert.deepEqual(markers, expected, label);
  // Only the mock child exits with 67. The host must return normally even after its final marker.
  assert.equal(result.signal, null, label + " host signal: " + result.signal);
  assert.equal(result.status, 0, label + " host status: " + result.status);
  return markers;
}
