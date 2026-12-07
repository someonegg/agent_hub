// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

import { api } from "../../src/client/api/client";
import { SESSION_ID, UPDATE_REVISION } from "./session.fixtures";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("serializes session list and message queries and maps 204 responses to null", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);

  const cases: {
    name: string;
    run: () => Promise<unknown>;
    expectedUrl: string;
  }[] = [
    {
      name: "plain sessions list",
      run: () => api.sessions({}),
      expectedUrl: "/api/v1/sessions",
    },
    {
      name: "explicit non-waiting sessions list",
      run: () => api.sessions({ wait: false }),
      expectedUrl: "/api/v1/sessions",
    },
    {
      name: "long-polling sessions list",
      run: () => api.sessions({ wait: true, revision: UPDATE_REVISION }),
      expectedUrl: `/api/v1/sessions?wait=true&revision=${UPDATE_REVISION}`,
    },
    {
      name: "plain session messages",
      run: () => api.messages(SESSION_ID, { after: 0, limit: 500 }),
      expectedUrl: `/api/v1/sessions/${SESSION_ID}/messages?after=0&limit=500`,
    },
    {
      name: "long-polling session messages",
      run: () =>
        api.messages(SESSION_ID, {
          after: 10,
          limit: 500,
          wait: true,
          revision: UPDATE_REVISION,
        }),
      expectedUrl: `/api/v1/sessions/${SESSION_ID}/messages?after=10&limit=500&wait=true&revision=${UPDATE_REVISION}`,
    },
  ];

  for (const { name, run, expectedUrl } of cases) {
    fetchMock.mockClear();
    expect(await run(), name).toBeNull();
    expect(fetchMock, name).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0], name).toBe(expectedUrl);
  }
});
