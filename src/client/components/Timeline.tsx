import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { MessageItem as MessageTimelineItem, TimelineItem } from "../../shared/domain";

import { t } from "../i18n";
import { EventMark } from "./EventMark";
import { InfiniteScrollSentinel } from "./InfiniteScrollSentinel";
import { isPlan, MessageItem } from "./MessageItem";
import { type UserInputCardEntry, UserInputItem } from "./UserInputItem";

const USER_INPUT_MARK = { kind: "user_input" as const };

interface TimelineProps {
  items: TimelineItem[];
  sessionId: string;
  hasMore: boolean;
  loading: boolean;
  readerBusy?: boolean;
  onLoadMore: () => void;
}

export const Timeline = memo(function Timeline({
  items,
  sessionId,
  hasMore,
  loading,
  readerBusy = loading,
  onLoadMore,
}: TimelineProps) {
  useTranslation();
  const latestPlanId = useMemo(() => {
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index]!;
      if (item.kind === "message" && isPlan(item)) return item.id;
    }
    return null;
  }, [items]);
  const [plans, setPlans] = useState(() => ({
    sessionId,
    latestPlanId,
    openIds: new Set(latestPlanId === null ? [] : [latestPlanId]),
  }));
  if (plans.sessionId !== sessionId || plans.latestPlanId !== latestPlanId) {
    setPlans({
      sessionId,
      latestPlanId,
      openIds: new Set(latestPlanId === null ? [] : [latestPlanId]),
    });
  }
  const togglePlan = useCallback((id: string) => {
    setPlans((current) => {
      const openIds = new Set(current.openIds);
      if (openIds.has(id)) openIds.delete(id);
      else openIds.add(id);
      return { ...current, openIds };
    });
  }, []);
  const entries = useMemo(() => projectUserInputCards(items), [items]);
  return (
    <>
      <ol className="timeline" aria-label={t("sessionTimeline")}>
        {entries.map((item) =>
          item.kind === "message" ? (
            <MessageRow
              key={`${sessionId}:${item.id}`}
              item={item}
              sessionId={sessionId}
              planOpen={isPlan(item) ? plans.openIds.has(item.id) : false}
              onTogglePlan={togglePlan}
            />
          ) : (
            <UserInputRow
              key={`${sessionId}:${item.id}`}
              id={item.id}
              ordinal={item.ordinal}
              timestamp={item.timestamp}
              request={item.request}
              response={item.response}
            />
          ),
        )}
      </ol>
      {hasMore ? (
        <InfiniteScrollSentinel
          enabled={!readerBusy}
          triggerKey={String(items.at(-1)?.ordinal ?? 0)}
          loading={loading}
          loadingLabel={t("loadingMoreMessages")}
          onLoadMore={onLoadMore}
        />
      ) : null}
    </>
  );
});

const MessageRow = memo(function MessageRow({
  item,
  sessionId,
  planOpen,
  onTogglePlan,
}: {
  item: MessageTimelineItem;
  sessionId: string;
  planOpen: boolean;
  onTogglePlan: (id: string) => void;
}) {
  return (
    <li
      className={`trace-event ${messageClass(item)}`}
      data-item-id={item.id}
      data-item-ordinal={item.ordinal}
    >
      <EventMark item={item} />
      <MessageItem
        item={item}
        sessionId={sessionId}
        planOpen={planOpen}
        onTogglePlan={onTogglePlan}
      />
    </li>
  );
});

const UserInputRow = memo(function UserInputRow({
  id,
  ordinal,
  timestamp,
  request,
  response,
}: Omit<UserInputCardEntry, "kind">) {
  return (
    <li className="trace-event user_input" data-item-id={id} data-item-ordinal={ordinal}>
      <EventMark item={USER_INPUT_MARK} />
      <UserInputItem timestamp={timestamp} request={request} response={response} />
    </li>
  );
});

function messageClass(item: MessageTimelineItem): string {
  if (item.role === "user") return "human";
  if (item.phase === "response") return "response";
  return "assistant";
}

type TimelineEntry = MessageTimelineItem | UserInputCardEntry;

function projectUserInputCards(items: readonly TimelineItem[]): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const latestRequests = new Map<string, UserInputCardEntry>();
  for (const item of items) {
    if (item.kind !== "user_input") {
      entries.push(item);
      continue;
    }
    const isRequest = item.stage === "request";
    if (!isRequest) {
      const card = latestRequests.get(item.callId);
      if (card) {
        card.response = item;
        continue;
      }
    }
    const card: UserInputCardEntry = {
      kind: "user_input",
      id: item.id,
      ordinal: item.ordinal,
      timestamp: item.timestamp,
      request: isRequest ? item : null,
      response: isRequest ? null : item,
    };
    if (isRequest) latestRequests.set(item.callId, card);
    entries.push(card);
  }
  return entries;
}
