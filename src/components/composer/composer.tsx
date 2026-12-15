"use client";

import { IMAGE_ACCEPT } from "@/lib/attachments/client-image";
import {
  ArrowUp,
  FileText,
  GitBranch,
  Paperclip,
  RotateCcw,
  RefreshCw,
  ShieldAlert,
  Square,
  X,
} from "lucide-react";
import {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type FormEvent,
} from "react";
import {
  repositoryInObjective,
  repositoryShortName,
} from "@/lib/coding/repository-ref";
import { IconButton } from "../ui/icon-button";

export type ComposerHandle = {
  focus: () => void;
};

export type ComposerAttachment = {
  id: string;
  filename: string;
  status: "stored" | "parsed" | "unsupported" | "failed";
  note: string | null;
};

/**
 * The message box. Enter sends, Shift+Enter starts a new line, and an input
 * method composition is never interrupted. Every control here does something:
 * Stop cancels the run, Retry repeats a failed request, Regenerate re-runs the
 * last objective. Attach uploads a file (PDF, text, Markdown, CSV, JSON,
 * code, images) that the run reads by relevance, not in full.
 */
export const Composer = forwardRef<
  ComposerHandle,
  {
    value: string;
    onChange: (value: string) => void;
    onSubmit: () => void;
    onCancel: () => void;
    onRetry: (() => void) | null;
    onRegenerate: (() => void) | null;
    running: boolean;
    cancelling: boolean;
    error: string | null;
    /** chat is the plain message box, agent the task box with attachments. */
    chrome?: "chat" | "agent";
    approvalAnchor: string | null;
    attachments?: ComposerAttachment[];
    uploading?: boolean;
    onAttach?: (file: File) => void;
    onRemoveAttachment?: (id: string) => void;
  }
>(function Composer(props, ref) {
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);

  useImperativeHandle(ref, () => ({
    focus: () => {
      const node = textarea.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(node.value.length, node.value.length);
    },
  }));

  useLayoutEffect(() => {
    const node = textarea.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 260)}px`;
  }, [props.value]);

  const repository = repositoryInObjective(props.value);
  const chrome = props.chrome ?? "agent";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    props.onSubmit();
  };

  return (
    <div className="composer-wrap">
      {props.approvalAnchor ? (
        <div className="composer-banner" role="status">
          <ShieldAlert size={15} aria-hidden="true" />
          <span>Osirus wartet auf deine Freigabe.</span>
          <a href={`#${props.approvalAnchor}`}>Prüfen</a>
        </div>
      ) : null}
      {props.error ? (
        <div className="composer-error" role="alert">
          <span>{props.error}</span>
          {props.onRetry ? (
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={props.onRetry}
            >
              <RotateCcw size={14} aria-hidden="true" />
              Erneut versuchen
            </button>
          ) : null}
        </div>
      ) : null}
      <form className="composer" onSubmit={submit}>
        <label htmlFor="composer-input" className="sr-only">
          Nachricht an Osirus
        </label>
        <textarea
          id="composer-input"
          ref={textarea}
          className="composer-input"
          value={props.value}
          onChange={(event) => props.onChange(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              props.onSubmit();
            }
          }}
          placeholder={
            props.running
              ? "Osirus arbeitet …"
              : chrome === "chat"
                ? "Nachricht"
                : "Beschreibe die Aufgabe …"
          }
          disabled={props.running}
          rows={1}
          aria-describedby={props.running ? undefined : "composer-hint"}
        />
        {props.attachments?.length ? (
          <ul className="composer-files" aria-label="Angehängte Dateien">
            {props.attachments.map((file) => (
              <li
                key={file.id}
                className={file.status === "parsed" ? "chip" : "chip chip-warn"}
                title={file.note ?? file.filename}
              >
                <FileText size={13} aria-hidden="true" />
                <span className="truncate">{file.filename}</span>
                {file.status !== "parsed" ? (
                  <span className="sr-only">{file.note}</span>
                ) : null}
                {props.onRemoveAttachment ? (
                  <button
                    type="button"
                    className="chip-remove"
                    aria-label={`${file.filename} entfernen`}
                    onClick={() => props.onRemoveAttachment?.(file.id)}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="composer-bar">
          <div className="composer-chips">
            {chrome === "agent" && props.onAttach ? (
              <>
                <input
                  ref={picker}
                  type="file"
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden="true"
                  accept={`${IMAGE_ACCEPT},.pdf,.txt,.md,.markdown,.csv,.tsv,.json,.ts,.tsx,.js,.jsx,.py,.go,.rs,.java,.sql,.yaml,.yml,.html,.css`}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) props.onAttach?.(file);
                    event.target.value = "";
                  }}
                />
                <IconButton
                  label={
                    props.uploading
                      ? "Wird hochgeladen…"
                      : "Foto oder Datei anhängen"
                  }
                  icon={Paperclip}
                  size="sm"
                  disabled={props.running || props.uploading}
                  onClick={() => picker.current?.click()}
                />
              </>
            ) : null}
            {repository ? (
              <span className="chip" title={repository}>
                <GitBranch size={13} aria-hidden="true" />
                <span className="truncate">
                  {repositoryShortName(repository)}
                </span>
              </span>
            ) : null}
          </div>
          <div className="composer-controls">
            {/* A locked box takes no keys: the hint would only mislead. */}
            {props.running ? null : (
              <span id="composer-hint" className="composer-hint">
                {chrome === "agent"
                  ? "Enter startet · Shift+Enter neue Zeile"
                  : "Enter sendet · Shift+Enter neue Zeile"}
              </span>
            )}
            {props.running ? (
              <button
                type="button"
                className="btn btn-sm btn-danger-quiet"
                onClick={props.onCancel}
                disabled={props.cancelling}
              >
                <Square size={12} aria-hidden="true" />
                {props.cancelling ? "Wird gestoppt…" : "Stopp"}
                {/* Visible label first in the accessible name (WCAG 2.5.3). */}
                {props.cancelling ? null : (
                  <span className="sr-only"> – diesen Lauf beenden</span>
                )}
              </button>
            ) : (
              <IconButton
                type="submit"
                tone="primary"
                label="Senden"
                icon={ArrowUp}
                disabled={!props.value.trim()}
              />
            )}
          </div>
        </div>
      </form>
      <div className="composer-after">
        {props.onRegenerate && !props.running ? (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={props.onRegenerate}
          >
            <RefreshCw size={13} aria-hidden="true" />
            Neu erzeugen
          </button>
        ) : null}
        <span className="composer-disclaimer">
          Osirus kann Fehler machen. Wichtige Ergebnisse prüfen.
        </span>
      </div>
    </div>
  );
});
