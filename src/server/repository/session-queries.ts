import { MAX_SESSION_MESSAGES_LIMIT } from "../../shared/session-messages.js";
import type { DomainTimelineRecord } from "../domain/session-domain.js";

export const MAX_ITEM_PAGE_BYTES = 4 * 1024 * 1024;

export class RepositoryQueryError extends Error {
  constructor(
    readonly code: "invalid_query" | "ordinal_out_of_range",
    message: string,
  ) {
    super(message);
  }
}

export class SessionQueries {
  // Published timeline records are immutable; release cached sizes with their records.
  readonly #itemBytes = new WeakMap<DomainTimelineRecord, number>();

  messages(
    timeline: readonly DomainTimelineRecord[],
    query: { after?: number; before?: number; limit?: number },
  ) {
    const { after, before, limit = 100 } = query;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SESSION_MESSAGES_LIMIT)
      throw new RepositoryQueryError(
        "invalid_query",
        `limit must be between 1 and ${MAX_SESSION_MESSAGES_LIMIT}`,
      );
    if (before !== undefined && after !== undefined)
      throw new RepositoryQueryError("invalid_query", "before cannot be combined with after");
    const cursor = after ?? before;
    if (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < 0))
      throw new RepositoryQueryError("invalid_query", "ordinal must be a nonnegative safe integer");

    const total = timeline.length;
    if (after !== undefined && after > total)
      throw new RepositoryQueryError(
        "ordinal_out_of_range",
        "after exceeds the current timeline range",
      );
    if (before !== undefined && before > total + 1)
      throw new RepositoryQueryError(
        "ordinal_out_of_range",
        "before exceeds the current timeline range",
      );

    const end = before === undefined ? total : Math.max(before - 1, 0);
    return after === undefined
      ? this.#readPage(timeline, end - 1, -1, limit).reverse()
      : this.#readPage(timeline, after, 1, limit);
  }

  #readPage(timeline: readonly DomainTimelineRecord[], index: number, step: number, limit: number) {
    const items: DomainTimelineRecord[] = [];
    let bytes = 0;
    for (; index >= 0 && index < timeline.length && items.length < limit; index += step) {
      const item = timeline[index]!;
      let itemBytes = this.#itemBytes.get(item);
      if (itemBytes === undefined) {
        itemBytes = Buffer.byteLength(JSON.stringify(item), "utf8");
        this.#itemBytes.set(item, itemBytes);
      }
      const size = itemBytes + (items.length ? 1 : 0);
      if (items.length > 0 && bytes + size > MAX_ITEM_PAGE_BYTES) break;
      items.push(item);
      bytes += size;
    }
    return items;
  }
}
