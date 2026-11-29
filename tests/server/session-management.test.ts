import { expect, it } from "vitest";

import { exitSteps, interruptSteps } from "../../src/server/adapters/shared/session-management.js";

it("moves to the end of the input and clears it before sending Escape", () => {
  expect(interruptSteps()).toEqual([
    { keys: ["C-e", "C-u"], delayMs: 0 },
    { keys: ["Escape"], delayMs: 100 },
  ]);
});

it("requests exit with two Ctrl+C bursts at the configured delays", () => {
  expect(exitSteps()).toEqual([
    {
      delayMs: 0,
      steps: [
        { keys: ["C-c"], delayMs: 0 },
        { keys: ["C-c"], delayMs: 200 },
      ],
    },
    {
      delayMs: 2400,
      steps: [
        { keys: ["C-c"], delayMs: 0 },
        { keys: ["C-c"], delayMs: 150 },
      ],
    },
  ]);
});
