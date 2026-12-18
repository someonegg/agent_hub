import { expect, it } from "vitest";

import { exitSteps, interruptSteps } from "../../src/server/adapters/shared/session-management.js";

it("moves to the end of the input before sending Escape to avoid triggering rewind", () => {
  const steps = interruptSteps();
  expect(steps.map((step) => step.keys)).toEqual([["C-e"], ["Escape"]]);
  expect(steps[0]!.delayMs).toBe(0);
  expect(steps[1]!.delayMs).toBeGreaterThan(0);
});

it("requests exit with two delayed Ctrl+C bursts", () => {
  const bursts = exitSteps();
  expect(bursts).toHaveLength(2);
  expect(bursts[0]!.delayMs).toBe(0);
  expect(bursts[1]!.delayMs).toBeGreaterThan(0);
  for (const burst of bursts) {
    expect(burst.steps.map((step) => step.keys)).toEqual([["C-c"], ["C-c"]]);
    expect(burst.steps[0]!.delayMs).toBe(0);
    expect(burst.steps[1]!.delayMs).toBeGreaterThan(0);
  }
});
