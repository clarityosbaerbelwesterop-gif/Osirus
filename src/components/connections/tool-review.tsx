"use client";

import { ChevronRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { McpToolUse, McpToolView } from "@/lib/connectors/mcp-types";
import { savedUse, shownUse, undecided } from "@/lib/ui/tool-review";
import { Badge } from "../ui/badge";
import { send } from "./send";

const USES: Array<[McpToolUse, string]> = [
  ["reads", "Liest · ohne Rückfrage"],
  ["asks", "Handelt · fragt jedes Mal"],
  ["off", "Aus"],
];

/** A decision belongs to the definition it was made for, not to the name. */
const keyOf = (tool: McpToolView) => `${tool.id}:${tool.seen}`;

/**
 * What a connected service may do: one choice per tool, taken over at once.
 * Open until the person has decided for the first time.
 */
export function ToolReview({
  serverId,
  tools,
  listed = false,
}: {
  serverId: string;
  tools: McpToolView[];
  /** A service from our own list, whose word on "reads" is worth showing. */
  listed?: boolean;
}) {
  const router = useRouter();
  const [chosen, setChosen] = useState<Record<string, McpToolUse>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const first = undecided(tools);
  const choiceFor = (tool: McpToolView) =>
    chosen[keyOf(tool)] ?? shownUse(tool, { first, listed });
  const open =
    first || tools.some((tool) => choiceFor(tool) !== savedUse(tool));

  const save = async () => {
    setBusy(true);
    setMessage(null);
    const result = await send(`/api/mcp/servers/${serverId}/tools`, "PUT", {
      tools: tools.map((tool) => ({
        id: tool.id,
        use: choiceFor(tool),
        seen: tool.seen,
      })),
    });
    setBusy(false);
    setMessage(
      result.ok
        ? "Gespeichert."
        : result.error === "changed"
          ? "Der Dienst hat seine Werkzeuge geändert. Sieh sie dir noch einmal an."
          : "Das hat nicht geklappt. Versuch es noch einmal.",
    );
    router.refresh();
  };

  return (
    <details className="disclosure conn-tools" open={first}>
      <summary>
        <ChevronRight size={14} aria-hidden="true" className="chevron" />
        Werkzeuge prüfen ({tools.length})
      </summary>
      <p className="subtle tool-review-lede">
        {first
          ? "Das ist ein Vorschlag. Er gilt erst, wenn du ihn übernimmst."
          : "Neue Werkzeuge des Dienstes bleiben aus, bis du sie erlaubst."}{" "}
        Was handelt, fragt dich jedes Mal. Namen und Beschreibungen stammen vom
        Dienst und sind nicht geprüft.
      </p>
      <ul className="tool-list">
        {tools.map((tool) => (
          <li key={tool.id} className="tool-item">
            <div className="tool-main">
              <p className="tool-name mono wrap-anywhere">{tool.name}</p>
              {tool.description ? (
                <details className="tool-about">
                  <summary>{tool.description}</summary>
                  {tool.parameters.length ? (
                    <p className="subtle tool-params">
                      Eingaben: {tool.parameters.join(", ")}
                    </p>
                  ) : null}
                </details>
              ) : null}
              {tool.flagged ? (
                <Badge tone="warning">
                  Beschreibung wollte dem Agenten Anweisungen geben
                </Badge>
              ) : null}
              {tool.serverSaysReads && choiceFor(tool) !== "reads" ? (
                <p className="subtle tool-params">
                  Laut Dienst liest dieses Werkzeug nur.
                </p>
              ) : null}
            </div>
            <select
              className="select tool-use"
              aria-label={`Was Osirus mit ${tool.name} darf`}
              value={choiceFor(tool)}
              disabled={busy}
              onChange={(event) => {
                const use = event.target.value as McpToolUse;
                setMessage(null);
                setChosen((now) => ({ ...now, [keyOf(tool)]: use }));
              }}
            >
              {USES.map(([use, label]) => (
                <option key={use} value={use}>
                  {label}
                </option>
              ))}
            </select>
          </li>
        ))}
      </ul>
      <div className="row tool-review-end">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !open}
          onClick={() => void save()}
        >
          {busy ? "Wird übernommen…" : "Übernehmen"}
        </button>
        <p className="subtle" role="status">
          {message}
        </p>
      </div>
    </details>
  );
}
