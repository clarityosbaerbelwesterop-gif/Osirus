"use client";

import { ArrowUp, ChevronRight, Play, Square } from "lucide-react";
import { useRef, useState } from "react";
import { isOver, type CloudAgentDetail } from "@/lib/cloud-agents/types";
import { permissionHint } from "@/lib/cloud-agents/words";
import {
  passesOnAcceptEdits,
  passesOnAutonomous,
  type CodingPermission,
} from "@/lib/coding/intent";
import type { EffortId } from "@/lib/product/surfaces";
import type { RunView } from "@/lib/ui/run-view";
import { ModelPicker } from "../agents-chat/model-picker";
import { useGatewayModels } from "../agents-chat/use-models";
import { EffortField } from "../coding/effort-field";
import { PermissionSwitch } from "../coding/permission-switch";
import { ask, type Answer } from "./ask";

/** The next task, with the settings that differ from the last one's. */
export type NextRun = {
  text: string;
  permission?: CodingPermission;
  model?: string | null;
  effort?: EffortId | null;
};

/** The most a word to an agent at work may be long (runtime notes). */
const NOTE_CHARS = 1_000;

/**
 * Where the person writes to the agent. While it works, a word it reads
 * before its next step, how much it may do without asking, and the stop;
 * once it is over, the next task in the same conversation.
 */
export function AgentReply({
  agent,
  view,
  problem,
  onProblem,
  onFollowUp,
  onChanged,
}: {
  /** With its status as the page knows it now. */
  agent: CloudAgentDetail;
  view: RunView | null;
  /** What went wrong on this page last, in words. */
  problem: string | null;
  onProblem: (message: string | null) => void;
  onFollowUp: (next: NextRun) => Promise<Answer<unknown>>;
  onChanged: () => Promise<unknown>;
}) {
  const over = isOver(agent.status);
  const live = view?.live ? view : null;
  const stopping = agent.status === "stopping";
  const [text, setText] = useState("");
  const [heard, setHeard] = useState(false);
  const [permission, setPermission] = useState(agent.permission);
  const [model, setModel] = useState(agent.model);
  const [effort, setEffort] = useState(agent.effort);
  // The list only: the choice here is this agent's, not the start box's.
  const { models, featured, freeOnly, error } = useGatewayModels(
    "osirus.cloud.model",
    { endpoint: "/api/models/code", auto: true },
  );
  // A model that left the plan is shown as "Auto", and sent as that.
  const usable =
    models === null || models.some(({ id }) => id === model) ? model : null;
  const [doing, setDoing] = useState<"send" | "stop" | "resume" | null>(null);
  const busy = useRef(false);

  /** One thing at a time, and what went wrong with it in words. */
  const act = async (
    what: "send" | "stop" | "resume",
    work: () => Promise<Answer<unknown>>,
  ) => {
    if (busy.current) return false;
    busy.current = true;
    setDoing(what);
    onProblem(null);
    setHeard(false);
    const answer = await work();
    busy.current = false;
    setDoing(null);
    if (!answer.ok) onProblem(answer.message);
    return answer.ok;
  };

  const ready =
    Boolean(text.trim()) && (over || live !== null) && !stopping && !doing;

  const send = async () => {
    if (!ready) return;
    const words = text.trim();
    const sent = await act("send", async () => {
      if (over)
        return onFollowUp({ text: words, permission, model: usable, effort });
      const answer = await ask(`/api/runtime/${agent.runId}/notes`, "POST", {
        text: words,
      });
      return answer.ok || answer.status !== 409
        ? answer
        : {
            ...answer,
            message:
              "Er ist gerade fertig geworden. Schick deine Nachricht noch einmal, dann arbeitet er damit weiter.",
          };
    });
    if (sent) setText("");
    if (over) return;
    setHeard(sent);
    await onChanged();
  };

  const stop = async () => {
    await act("stop", async () => {
      const answer = await ask(`/api/cloud-agents/${agent.id}/stop`, "POST");
      // It was done before the click arrived: nothing is left to stop.
      return !answer.ok && answer.status === 409
        ? { ok: true, body: null }
        : answer;
    });
    await onChanged();
  };

  const resume = async () => {
    await act("resume", () =>
      ask(`/api/runtime/${agent.runId}/pause`, "POST", { action: "resume" }),
    );
    await onChanged();
  };

  const allow = async (next: CodingPermission) => {
    const before = permission;
    setPermission(next);
    if (!live) return;
    onProblem(null);
    const answer = await ask(`/api/runtime/${live.runId}/intent`, "POST", {
      permission: next,
    });
    if (!answer.ok) {
      setPermission(before);
      return onProblem(answer.message);
    }
    // What the new position lets through is waiting right now: let it go.
    const passes =
      next === "autonomous"
        ? passesOnAutonomous
        : next === "accept-edits"
          ? passesOnAcceptEdits
          : () => false;
    const waiting = live.pendingApprovals.find((item) => passes(item.toolId));
    if (waiting)
      await ask(`/api/runtime/${live.runId}/approvals/${waiting.id}`, "POST", {
        decision: "approved",
      });
    await onChanged();
  };

  return (
    <form
      className="code-composer ca-box"
      aria-label="Nachricht an den Cloud Agent"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      {problem ? (
        <p className="composer-error" role="alert">
          {problem}
        </p>
      ) : heard && !over ? (
        <p className="composer-banner" role="status">
          Er liest deine Nachricht vor dem nächsten Schritt.
        </p>
      ) : null}
      <label className="sr-only" htmlFor="ca-reply">
        {over ? "Nächste Aufgabe" : "Nachricht"}
      </label>
      <textarea
        id="ca-reply"
        className="composer-input"
        rows={over ? 2 : 1}
        maxLength={over ? 20_000 : NOTE_CHARS}
        value={text}
        placeholder={
          over
            ? "Schreib ihm, wie es weitergeht …"
            : "Nachricht an deinen Cloud Agent …"
        }
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          // A word to an agent at work is one line; a task may have more.
          if (over ? event.metaKey || event.ctrlKey : !event.shiftKey) {
            event.preventDefault();
            void send();
          }
        }}
      />
      {over ? (
        <details className="disclosure">
          <summary>
            <ChevronRight size={14} aria-hidden="true" className="chevron" />
            Modell und Aufwand
          </summary>
          <div className="coding-picks">
            <div className="coding-model">
              <span className="coding-model-label">Modell</span>
              <ModelPicker
                models={models}
                featured={featured}
                value={usable}
                onChange={(id) => setModel(id || null)}
                freeOnly={freeOnly}
                error={error}
                allowAuto
              />
            </div>
            <EffortField
              chosen={effort}
              suggestion={null}
              onChoose={setEffort}
            />
          </div>
        </details>
      ) : null}
      <div className="composer-bar">
        <PermissionSwitch
          value={permission}
          hintFor={(id) =>
            permissionHint(id, agent.kind === "code" ? agent.repository : null)
          }
          onChange={(next) => void allow(next)}
        />
        <div className="code-actions">
          {agent.status === "paused" ? (
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={doing !== null}
              onClick={() => void resume()}
            >
              <Play size={12} aria-hidden="true" />
              Fortsetzen
            </button>
          ) : null}
          {over ? null : (
            <button
              type="button"
              className="btn btn-sm btn-danger-quiet"
              disabled={stopping || doing !== null || !agent.runId}
              onClick={() => void stop()}
            >
              <Square size={12} aria-hidden="true" />
              {stopping || doing === "stop" ? "Wird gestoppt …" : "Stoppen"}
            </button>
          )}
          {over ? (
            <button
              type="submit"
              className="btn btn-sm btn-primary"
              disabled={!ready}
              aria-busy={doing === "send"}
            >
              {doing === "send" ? "Startet …" : "Weiterarbeiten lassen"}
            </button>
          ) : (
            <button
              type="submit"
              className="btn btn-sm btn-primary"
              aria-label="Nachricht senden"
              title="Nachricht senden"
              disabled={!ready}
            >
              <ArrowUp size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
