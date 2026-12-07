import type { SessionListResponse, SessionMessagesResponse } from "../../shared/api-contract";

export type ReadingPosition =
  | { mode: "bottom" }
  | {
      mode: "anchor";
      itemId: string;
      ordinal: number;
      offsetTop: number;
      scrollTop: number;
    }
  | {
      mode: "offset";
      scrollTop: number;
    };

const MESSAGE_CACHE_BUDGET_BYTES = 32 * 1024 * 1024;

export class SessionMessageCache {
  #entries = new Map<
    string,
    { page: SessionMessagesResponse; bytes: number; itemsBytes: number }
  >();
  #itemBytes = new WeakMap<SessionMessagesResponse["items"][number], number>();
  #totalBytes = 0;

  constructor(private readonly budgetBytes = MESSAGE_CACHE_BUDGET_BYTES) {}

  read(key: string, markAccessed: boolean) {
    const entry = this.#entries.get(key);
    if (entry && markAccessed) {
      this.#entries.delete(key);
      this.#entries.set(key, entry);
    }
    return entry?.page ?? null;
  }

  store(key: string, page: SessionMessagesResponse | null) {
    if (!page) {
      this.#remove(key);
      return;
    }

    const { items, ...metadata } = page;
    const existing = this.#entries.get(key);
    // Estimate two bytes per serialized character. Reuse item sizes across polls and pages.
    const metadataBytes = JSON.stringify(metadata).length * 2;
    let itemsBytes = 0;
    if (existing && existing.page.items === items) {
      itemsBytes = existing.itemsBytes;
    } else {
      for (const item of items) {
        let itemBytes = this.#itemBytes.get(item);
        if (itemBytes === undefined) {
          itemBytes = (JSON.stringify(item).length + 1) * 2;
          this.#itemBytes.set(item, itemBytes);
        }
        itemsBytes += itemBytes;
        if (metadataBytes + itemsBytes > this.budgetBytes) break;
      }
    }
    const bytes = metadataBytes + itemsBytes;
    if (bytes > this.budgetBytes) {
      this.#remove(key);
      return;
    }

    this.#remove(key);
    this.#totalBytes += bytes;
    this.#entries.set(key, { page, bytes, itemsBytes });
    for (const oldest of this.#entries.keys()) {
      if (this.#totalBytes <= this.budgetBytes) break;
      this.#remove(oldest);
    }
  }

  #remove(key: string) {
    const entry = this.#entries.get(key);
    if (!entry) return;
    this.#totalBytes -= entry.bytes;
    this.#entries.delete(key);
  }
}

export class SessionCache {
  list: SessionListResponse | null = null;
  #tailingPages = new WeakMap<SessionMessagesResponse, boolean>();
  #openReader: { id: string; ordinal: number } | null = null;
  #readingPositions = new Map<string, ReadingPosition>();

  constructor(
    private readonly messageCache: SessionMessageCache,
    private readonly node: string | undefined,
  ) {}

  messages(id: string, markAccessed = false) {
    return this.messageCache.read(JSON.stringify([this.node, id]), markAccessed);
  }

  loadedOrdinal(id: string) {
    if (this.#openReader?.id === id) return this.#openReader.ordinal;
    return this.messages(id)?.items.at(-1)?.ordinal ?? 0;
  }

  reportLoadedOrdinal(id: string, ordinal: number | null) {
    if (ordinal !== null) this.#openReader = { id, ordinal };
    else if (this.#openReader?.id === id) this.#openReader = null;
  }

  isTailing(page: SessionMessagesResponse | null) {
    return (
      page !== null &&
      (this.#tailingPages.get(page) ?? (page.items.at(-1)?.ordinal ?? 0) >= page.total)
    );
  }

  storeMessages(id: string, page: SessionMessagesResponse | null, tailing?: boolean) {
    if (page && tailing !== undefined) this.#tailingPages.set(page, tailing);
    this.messageCache.store(JSON.stringify([this.node, id]), page);
  }

  readingPosition(id: string): ReadingPosition | null {
    return this.#readingPositions.get(id) ?? null;
  }

  storeReadingPosition(id: string, position: ReadingPosition | null) {
    if (!position) {
      this.#readingPositions.delete(id);
      return;
    }
    this.#readingPositions.set(id, position);
  }
}
