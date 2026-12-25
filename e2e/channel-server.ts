import type { Page, Route } from "@playwright/test";
import {
  channelFixture,
  GENERAL,
  historyFixture,
  id,
  LEA,
  message,
  threadFixture,
} from "../src/app/ui-fixtures/channel-data";
import type { ChannelSurface } from "../src/app/ui-fixtures/channel-surfaces";
import type {
  ChannelView,
  MessageView,
  RecapView,
  SearchHit,
} from "../src/lib/teams/channel-types";

// The channel routes in memory, for the browser journeys: messages are
// stored, get a place and a number, and come back with the next look, as from
// the real routes (tests/team-channels-routes.test.ts holds those to it).

const PAGE = 50;

export type Asked = { method: string; path: string; body: unknown };

export async function serveChannels(
  page: Page,
  surface: ChannelSurface = "team-channels",
) {
  const now = new Date();
  const { room, start, channel } = channelFixture(surface, now);
  const all: MessageView[] =
    surface === "team-channels"
      ? [...room.messages, ...threadFixture(now)]
      : surface === "team-channels-history"
        ? historyFixture(now)
        : [...room.messages];
  const channels: ChannelView[] = start.channels.map((one) => ({ ...one }));
  const asked: Asked[] = [];
  let rev = start.rev;
  /** Changed since the page was opened, by number. */
  const touched = new Map<string, number>();

  const server = {
    asked,
    all,
    /** The next requests to a path fail like this. */
    failing: new Map<string, { status: number; json: unknown } | "offline">(),
    /** Hold back what is posted until this is resolved. */
    hold: Promise.resolve(),
    /** What the AI has to say about the new messages. */
    recap: { text: "", read: 0, more: false } as RecapView,
    found: [] as SearchHit[],

    /** Somebody writes, or a message changes. */
    store(one: MessageView) {
      rev += 1;
      const at = all.findIndex((known) => known.id === one.id);
      const stored = {
        ...one,
        changed: rev,
        position: at < 0 ? rev : one.position,
      };
      if (at < 0) all.push(stored);
      else all[at] = stored;
      if (one.threadId) {
        const above = all.find((known) => known.id === one.threadId)!;
        const answers = all.filter(
          (known) =>
            known.threadId === above.id &&
            !known.deleted &&
            (known.answer ?? "done") === "done",
        );
        above.changed = rev;
        above.thread = {
          answers: answers.length,
          last: answers.at(-1)?.position ?? 0,
          lastAt: answers.at(-1)?.createdAt ?? null,
          working: all.some(
            (known) =>
              known.threadId === above.id && known.answer === "working",
          ),
          unanswered: false,
        };
      }
      return stored;
    },
    say(
      n: number,
      authorId: string,
      body: string,
      rest: Partial<MessageView> = {},
    ) {
      return server.store(
        message(n, authorId, 0, body, { channelId: channel.id, ...rest }),
      );
    },
    /** What the list of channels says about one of them. */
    number(channelId: string, change: Partial<ChannelView>) {
      Object.assign(
        channels.find((one) => one.id === channelId)!,
        change,
      );
      rev += 1;
      touched.set(channelId, rev);
    },
    posts: () =>
      asked.filter(
        (one) => one.method === "POST" && !one.path.endsWith("/read"),
      ),
    /** What was marked as read, and up to where. */
    reads: () => asked.filter((one) => one.path.endsWith("/read")),
  };

  const flow = (threadId: string | null) =>
    all
      .filter((one) => one.threadId === threadId)
      .sort((a, b) => a.position - b.position);
  const pageOf = (list: MessageView[], query: URLSearchParams) => {
    const before = Number(query.get("before") ?? Infinity);
    const after = query.get("after");
    if (after !== null) {
      const from = list.filter((one) => one.position > Number(after));
      return {
        messages: from.slice(0, PAGE),
        earlier: true,
        later: from.length > PAGE,
      };
    }
    const until = list.filter((one) => one.position < before);
    return {
      messages: until.slice(-PAGE),
      earlier: until.length > PAGE,
      later: before !== Infinity,
    };
  };

  function answer(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Record<string, unknown> | null,
  ): { status?: number; json: unknown } {
    const [, rest = ""] = path.split("/api/teams/");
    const [kind, first, second, third] = rest.split("/");
    if (rest === "channels/changes") {
      const since = Number(query.get("since"));
      return {
        json: {
          teamId: id(100),
          rev,
          reset: false,
          messages: all.filter((one) => one.changed > since),
          channels: channels.filter(
            (one) => query.get("all") || (touched.get(one.id) ?? 0) > since,
          ),
          people: null,
        },
      };
    }
    if (rest === "channels/search")
      return { json: { hits: server.found, more: false } };
    if (rest === "channels" && method === "POST")
      return { status: 201, json: { channel: { id: id(600) } } };
    if (kind === "channels" && !second && method === "PATCH") {
      const known = channels.find((one) => one.id === first)!;
      return { json: { channel: Object.assign(known, body) } };
    }
    if (kind === "channels" && second === "read") {
      server.number(first!, { unread: 0, mentions: 0 });
      return { json: { read: true } };
    }
    if (kind === "channels" && second === "recap")
      return { json: server.recap };
    if (kind === "channels" && second === "threads") {
      const above = all.find((one) => one.id === third);
      return above
        ? { json: { above, ...pageOf(flow(above.id), query) } }
        : { status: 404, json: { error: "no_message" } };
    }
    if (kind === "channels" && second === "messages" && method === "GET")
      return {
        json: {
          ...room,
          rev,
          readTo: rev,
          ...pageOf(flow(null), query),
        },
      };
    if (kind === "channels" && second === "messages") {
      const { key, threadId } = body as { key: string; threadId: string };
      const known = all.find((one) => one.key === key);
      const text = body!.body as string;
      const stored =
        known ?? server.say(9_000 + rev, LEA, text, { key, threadId });
      const replies =
        !known && /@Osirus\b/.test(text)
          ? [
              server.say(9_500 + rev, LEA, "", {
                threadId: threadId ?? stored.id,
                answer: "working",
              }),
            ]
          : [];
      return {
        status: 201,
        json: {
          messages: [all.find((one) => one.id === stored.id), ...replies],
        },
      };
    }
    if (rest === "tasks") {
      const { title, assigneeId, messageId } = body as {
        title: string;
        assigneeId: string | null;
        messageId: string;
      };
      const task = { id: id(700 + rev), title, assigneeId };
      const known = all.find((one) => one.id === messageId)!;
      return {
        status: 201,
        json: {
          task: { id: task.id },
          messages: [
            server.store({ ...known, task: { ...task, state: "open" } }),
          ],
        },
      };
    }
    if (kind === "messages") {
      const known = all.find((one) => one.id === first);
      if (!known) return { status: 404, json: { error: "no_message" } };
      const changed =
        second === "answer"
          ? { answer: method === "DELETE" ? "stopped" : "working" }
          : method === "DELETE"
            ? { body: "", deleted: true, thread: known.thread }
            : { body: body!.body as string, edited: true };
      return {
        json: {
          messages: [server.store({ ...known, ...changed } as MessageView)],
        },
      };
    }
    return { json: { ok: true } };
  }

  await page.route("**/api/teams/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const body = request.postDataJSON() as Record<string, unknown> | null;
    if (!url.pathname.endsWith("/changes"))
      asked.push({ method, path: url.pathname, body });
    const failure = server.failing.get(`${method} ${url.pathname}`);
    if (failure === "offline") return route.abort("internetdisconnected");
    if (failure)
      return route.fulfill({ status: failure.status, json: failure.json });
    if (method === "POST" && /\/(messages|recap)$/.test(url.pathname))
      await server.hold;
    const given = answer(method, url.pathname, url.searchParams, body);
    return route.fulfill({ status: given.status ?? 200, json: given.json });
  });
  return server;
}

export type ChannelServer = Awaited<ReturnType<typeof serveChannels>>;
export { GENERAL, id };
