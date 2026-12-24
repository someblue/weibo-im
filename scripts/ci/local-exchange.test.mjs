import assert from "node:assert/strict";
import { test } from "node:test";
import { summary } from "./local-exchange.mjs";

test("a green process must actually run both reviewed archive cases", () => {
  const assertionResults = ["", "fixture-password"].map(p => ({
    fullName: "exchanges portable snapshots (" + p + ")", status: "passed", failureMessages: [],
  }));
  const result = { success: true, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0,
    numTotalTests: 2, numPassedTests: 2, startTime: 5, testResults: [{ status: "passed", endTime: 10, assertionResults }] };
  assert.equal(summary(result, "exchange").names[0], 2);
  assert.throws(() => summary(result, "migration"));
  for (const change of [r => r.success = false, r => r.numPendingTests++, r => r.numFailedTests++,
    r => r.testResults[0].assertionResults.pop(), r => r.testResults[0].assertionResults[0].status = "skipped",
    r => r.testResults[0].assertionResults[0] = r.testResults[0].assertionResults[1]]) {
    const bad = structuredClone(result);
    change(bad);
    assert.throws(() => summary(bad, "exchange"));
  }
});
