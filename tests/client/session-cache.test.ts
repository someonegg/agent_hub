import { expect, it } from "vitest";

import { SessionCache, SessionMessageCache } from "../../src/client/state/session-cache";
import { firstPage, SESSION_ID } from "./session.fixtures";

const page = { ...firstPage, items: [] };
const pageBytes = JSON.stringify({ ...page, items: undefined }).length * 2;

it("promotes reads on open across nodes while ordinary queries leave the order alone", () => {
  const messages = new SessionMessageCache(pageBytes * 2);
  const local = new SessionCache(messages, "local");
  const remote = new SessionCache(messages, "remote");

  local.storeMessages(SESSION_ID, page);
  remote.storeMessages(SESSION_ID, page);
  expect(local.messages(SESSION_ID, true)).toBe(page);
  expect(remote.messages(SESSION_ID)).toBe(page);
  local.storeMessages("another-session", page);

  expect(remote.messages(SESSION_ID)).toBeNull();
  expect(local.messages(SESSION_ID)).toBe(page);
  expect(local.messages("another-session")).toBe(page);
});

it("promotes an overwritten entry before evicting across nodes", () => {
  const updated = {
    ...page,
    session: { ...page.session, title: "Updated session title and state" },
  };
  const messages = new SessionMessageCache(pageBytes * 2);
  const local = new SessionCache(messages, "local");
  const remote = new SessionCache(messages, "remote");
  local.storeMessages(SESSION_ID, page);
  remote.storeMessages(SESSION_ID, page);
  local.storeMessages(SESSION_ID, updated);

  expect(local.messages(SESSION_ID)).toBe(updated);
  expect(remote.messages(SESSION_ID)).toBeNull();
});

it("discards an oversized history without evicting other histories", () => {
  const cache = new SessionCache(new SessionMessageCache(pageBytes * 2), "local");

  cache.storeMessages(SESSION_ID, page);
  cache.storeMessages("another-session", page);
  cache.storeMessages(SESSION_ID, {
    ...page,
    session: { ...page.session, title: "a".repeat(pageBytes) },
  });

  expect(cache.messages(SESSION_ID)).toBeNull();
  expect(cache.messages("another-session")).toBe(page);
});

it("keeps reading positions per node independent of message cache eviction and resets", () => {
  const messages = new SessionMessageCache(pageBytes);
  const local = new SessionCache(messages, "local");
  const remote = new SessionCache(messages, "remote");
  const position = { mode: "bottom" } as const;

  local.storeMessages(SESSION_ID, page);
  local.storeReadingPosition(SESSION_ID, position);
  remote.storeMessages(SESSION_ID, page);

  expect(local.messages(SESSION_ID)).toBeNull();
  expect(local.readingPosition(SESSION_ID)).toEqual(position);
  expect(remote.readingPosition(SESSION_ID)).toBeNull();

  local.storeMessages(SESSION_ID, null);
  expect(local.readingPosition(SESSION_ID)).toEqual(position);

  local.storeReadingPosition(SESSION_ID, null);
  expect(local.readingPosition(SESSION_ID)).toBeNull();
});

it("counts unchanged items toward the byte budget when metadata changes", () => {
  const itemsBytes = firstPage.items.reduce(
    (sum, item) => sum + (JSON.stringify(item).length + 1) * 2,
    0,
  );
  const cache = new SessionCache(new SessionMessageCache(pageBytes + itemsBytes + 2), "local");

  cache.storeMessages(SESSION_ID, firstPage);
  const updatedMetadata = {
    ...firstPage,
    session: { ...firstPage.session, title: `${firstPage.session.title}!` },
  };
  cache.storeMessages(SESSION_ID, updatedMetadata);
  expect(cache.messages(SESSION_ID)).toBe(updatedMetadata);

  cache.storeMessages(SESSION_ID, {
    ...firstPage,
    session: { ...firstPage.session, title: `${firstPage.session.title}!!` },
  });
  expect(cache.messages(SESSION_ID)).toBeNull();
});
