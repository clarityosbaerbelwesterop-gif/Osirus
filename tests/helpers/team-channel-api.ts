import { randomUUID } from "node:crypto";
import type {
  ChangesView,
  ChannelView,
  MessageView,
  PageView,
  RoomView,
  SearchHit,
} from "../../src/lib/teams/channel-types";

// The channel routes as a page calls them. A test file mocks the database
// and the session first and hands the loaded route modules over.

type Handler = (
  request: Request,
  context: { params: Promise<never> },
) => Promise<Response>;
type Module = Partial<Record<"GET" | "POST" | "PATCH" | "DELETE", unknown>>;

export type Answered = {
  status: number;
  error?: string;
  message?: string;
  channel?: ChannelView;
  messages?: MessageView[];
  hits?: SearchHit[];
  more?: boolean;
  answer?: string;
  task?: { id: string };
};

export const ORIGIN = "https://osirus.test";

export function channelApi(routes: {
  channels: Module;
  channel: Module;
  messages: Module;
  thread: Module;
  read: Module;
  changes: Module;
  search: Module;
  message: Module;
  answer: Module;
  tasks: Module;
}) {
  const call = async <T = Answered>(
    route: Module,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    input: {
      params?: Record<string, string>;
      query?: Record<string, string | number | undefined>;
      body?: unknown;
      origin?: string;
    } = {},
  ): Promise<T & { status: number }> => {
    const url = new URL(`${ORIGIN}/api/teams`);
    for (const [name, value] of Object.entries(input.query ?? {}))
      if (value !== undefined) url.searchParams.set(name, String(value));
    const response = await (route[method] as Handler)(
      new Request(url, {
        method,
        headers: {
          origin: input.origin ?? ORIGIN,
          ...(input.body === undefined
            ? {}
            : { "content-type": "application/json" }),
        },
        ...(input.body === undefined
          ? {}
          : { body: JSON.stringify(input.body) }),
      }),
      { params: Promise.resolve((input.params ?? {}) as never) },
    );
    return {
      ...((await response.json()) as T),
      status: response.status,
    };
  };

  return {
    call,
    create: (body: unknown, origin?: string) =>
      call(routes.channels, "POST", { body, origin }),
    change: (channelId: string, body: unknown) =>
      call(routes.channel, "PATCH", { params: { channelId }, body }),
    post: (
      channelId: string,
      body: string,
      more: { threadId?: string; key?: string } = {},
    ) =>
      call(routes.messages, "POST", {
        params: { channelId },
        body: { key: randomUUID(), body, ...more },
      }),
    open: (channelId: string, target?: string) =>
      call<RoomView>(routes.messages, "GET", {
        params: { channelId },
        query: { target },
      }),
    page: (channelId: string, query: { before?: number; after?: number }) =>
      call<PageView>(routes.messages, "GET", { params: { channelId }, query }),
    thread: (channelId: string, threadId: string, before?: number) =>
      call<PageView & { above: MessageView }>(routes.thread, "GET", {
        params: { channelId, threadId },
        query: { before },
      }),
    read: (channelId: string, to: number, threadId: string | null = null) =>
      call(routes.read, "POST", {
        params: { channelId },
        body: { to, threadId },
      }),
    changes: (since: number, channel?: string, all?: "1") =>
      call<ChangesView>(routes.changes, "GET", {
        query: { since, channel, all },
      }),
    search: (q: string, before?: number) =>
      call(routes.search, "GET", { query: { q, before } }),
    edit: (messageId: string, body: string) =>
      call(routes.message, "PATCH", { params: { messageId }, body: { body } }),
    remove: (messageId: string) =>
      call(routes.message, "DELETE", { params: { messageId } }),
    stop: (messageId: string) =>
      call(routes.answer, "DELETE", { params: { messageId } }),
    askAgain: (messageId: string) =>
      call(routes.answer, "POST", { params: { messageId } }),
    makeTask: (body: {
      title: string;
      messageId: string;
      assigneeId?: string;
    }) => call(routes.tasks, "POST", { body }),
  };
}
