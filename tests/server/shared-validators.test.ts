import { describe, expect, it } from "vitest";

import { HttpQueryError, invalid, only, optional } from "../../src/server/http/query-params.js";
import { validTmuxSocketPath } from "../../src/server/interaction/tmux-target.js";
import { isPermissionMode, PERMISSION_MODES } from "../../src/shared/permission-mode.js";
import {
  parseLaunchOverrides,
  SESSION_EFFORTS,
} from "../../src/shared/session-launch-overrides.js";
import { validTaskName } from "../../src/shared/task-name.js";

describe("shared launch and query validators", () => {
  it("validates permission modes", () => {
    for (const mode of PERMISSION_MODES) expect(isPermissionMode(mode), mode).toBe(true);
    for (const invalidMode of ["", "invalid", "AUTO", null, undefined, false, 1]) {
      expect(isPermissionMode(invalidMode), JSON.stringify(invalidMode)).toBe(false);
    }
  });

  it("validates task names", () => {
    for (const value of ["", "fix-bug", "release 1.2 (rc)"]) {
      expect(validTaskName(value), JSON.stringify(value)).toBe(true);
    }
    for (const value of ["a<b", "a>b", "a\nb", "a\rb", "a\0b", null, undefined, 42]) {
      expect(validTaskName(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("parses and validates model and effort overrides", () => {
    expect(parseLaunchOverrides(undefined, undefined)).toEqual({});
    expect(parseLaunchOverrides(" custom-model ", "high")).toEqual({
      model: "custom-model",
      effort: "high",
    });
    for (const effort of SESSION_EFFORTS) {
      expect(parseLaunchOverrides(undefined, effort), effort).toEqual({ effort });
    }
    for (const [model, effort] of [
      ["", undefined],
      ["   ", undefined],
      ["bad\0model", undefined],
      [null, undefined],
      [123, undefined],
      [undefined, "none"],
      [undefined, null],
      [undefined, "HIGH"],
    ] as const) {
      expect(() => parseLaunchOverrides(model, effort), JSON.stringify([model, effort])).toThrow();
    }
  });

  it("validates tmux socket paths", () => {
    for (const value of ["/tmp/tmux-1000/default", "/private/tmp/tmux-501/default"]) {
      expect(validTmuxSocketPath(value), JSON.stringify(value)).toBe(true);
    }
    for (const value of ["", "tmp/socket", "/tmp/a\0b", "/tmp/a\nb", "/tmp/a\rb", null, 42]) {
      expect(validTmuxSocketPath(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("validates HTTP query parameter uniqueness and allow-lists", () => {
    const params = new URLSearchParams("after=0&limit=10");
    expect(optional(params, "after")).toBe("0");
    expect(optional(params, "before")).toBeUndefined();
    expect(() => only(params, ["after", "limit"])).not.toThrow();
    expect(() => optional(new URLSearchParams("after=0&after=1"), "after")).toThrow(HttpQueryError);
    expect(() => only(params, ["after"])).toThrow(HttpQueryError);
    expect(() => invalid("bad query")).toThrow(HttpQueryError);
  });
});
