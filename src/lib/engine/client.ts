import { ENGINE_USER } from "./config";

// The Code engine's HTTP API, as far as Osirus uses it: one session per
// run, its messages and the calls it waits to have approved. Every request
// has its own deadline: an engine that stops answering is restarted by the
// host (host.ts), never waited on.

export type EngineToolState =
  | { status: "pending"; input?: Record<string, unknown> }
  | {
      status: "running";
      input?: Record<string, unknown>;
      title?: string;
      metadata?: Record<string, unknown>;
      time?: { start: number };
    }
  | {
      status: "completed";
      input: Record<string, unknown>;
      output: string;
      title?: string;
      metadata?: Record<string, unknown>;
      time?: { start: number; end: number };
    }
  | {
      status: "error";
      input?: Record<string, unknown>;
      error: string;
      metadata?: Record<string, unknown>;
      time?: { start: number; end: number };
    };

export type EnginePart =
  | {
      id: string;
      messageID: string;
      type: "tool";
      callID: string;
      tool: string;
      state: EngineToolState;
    }
  | { id: string; messageID: string; type: "text"; text: string }
  | { id: string; messageID: string; type: string; [key: string]: unknown };

export type EngineMessage = {
  info: {
    id: string;
    role: "user" | "assistant";
    finish?: string;
    error?: { name?: string; data?: { message?: string } } | null;
    time?: { created: number; completed?: number };
  };
  parts: EnginePart[];
};

export type EngineAsk = {
  id: string;
  sessionID: string;
  permission: string;
  patterns: string[];
  metadata: Record<string, unknown>;
  tool?: { messageID: string; callID: string };
};

export type EngineStatus = { type: "idle" | "busy" | "retry" } & Record<
  string,
  unknown
>;

export class EngineUnavailable extends Error {
  constructor(reason: string) {
    super(`engine_unavailable: ${reason}`);
    this.name = "EngineUnavailable";
  }
}

/** The engine no longer knows this session (its data was lost). */
export class EngineSessionMissing extends Error {
  constructor() {
    super("engine_session_missing");
    this.name = "EngineSessionMissing";
  }
}

export type EngineClient = ReturnType<typeof engineClient>;

export function engineClient(input: {
  baseUrl: string;
  password: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}) {
  const doFetch = input.fetchImpl ?? fetch;
  const base = input.baseUrl.replace(/\/+$/, "");
  const auth = `Basic ${Buffer.from(`${ENGINE_USER}:${input.password}`).toString("base64")}`;

  async function call<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: unknown,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    const deadline = AbortSignal.timeout(
      options.timeoutMs ?? input.timeoutMs ?? 15_000,
    );
    const signal = options.signal
      ? AbortSignal.any([deadline, options.signal])
      : deadline;
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        method,
        headers: {
          authorization: auth,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
        cache: "no-store",
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw new EngineUnavailable(
        error instanceof Error ? error.name : "network",
      );
    }
    if (!response.ok) {
      // A 5xx or a gateway answer means the engine is not serving; a 4xx is
      // Osirus asking wrongly and is reported as such.
      if (response.status >= 500 || response.status === 401)
        throw new EngineUnavailable(`http_${response.status}`);
      if (
        response.status === 404 &&
        path.startsWith("/session/") &&
        path !== "/session/status"
      )
        throw new EngineSessionMissing();
      throw new Error(
        `engine_request_failed: ${method} ${path} ${response.status}`,
      );
    }
    const text = await response.text();
    return (text ? JSON.parse(text) : null) as T;
  }

  return {
    async health(signal?: AbortSignal) {
      return call<{ healthy?: boolean; version?: string }>(
        "GET",
        "/global/health",
        undefined,
        { timeoutMs: 5_000, signal },
      );
    },
    async createSession(body: {
      title: string;
      permission: Array<{
        permission: string;
        pattern: string;
        action: string;
      }>;
    }) {
      return call<{ id: string }>("POST", "/session", body);
    },
    async updatePermission(
      sessionId: string,
      permission: Array<{
        permission: string;
        pattern: string;
        action: string;
      }>,
    ) {
      await call("PATCH", `/session/${encodeURIComponent(sessionId)}`, {
        permission,
      });
    },
    /** Send a message; the engine works on it in the background. */
    async prompt(
      sessionId: string,
      body: {
        text: string;
        system?: string;
        model: { providerID: string; modelID: string };
      },
    ) {
      await call(
        "POST",
        `/session/${encodeURIComponent(sessionId)}/prompt_async`,
        {
          parts: [{ type: "text", text: body.text }],
          model: body.model,
          ...(body.system ? { system: body.system } : {}),
        },
      );
    },
    /** Busy sessions; an idle one is absent. */
    async status() {
      return call<Record<string, EngineStatus>>("GET", "/session/status");
    },
    async asks() {
      return call<EngineAsk[]>("GET", "/permission");
    },
    async reply(askId: string, reply: "once" | "reject", message?: string) {
      await call("POST", `/permission/${encodeURIComponent(askId)}/reply`, {
        reply,
        ...(message ? { message } : {}),
      });
    },
    async messages(sessionId: string, limit?: number) {
      return call<EngineMessage[]>(
        "GET",
        `/session/${encodeURIComponent(sessionId)}/message${limit ? `?limit=${limit}` : ""}`,
        undefined,
        { timeoutMs: 30_000 },
      );
    },
    async abort(sessionId: string) {
      await call("POST", `/session/${encodeURIComponent(sessionId)}/abort`);
    },
  };
}
