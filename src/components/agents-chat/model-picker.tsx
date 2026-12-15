"use client";

import { Brain, Check, ChevronDown, Search, Sparkles } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { cx } from "../ui/cx";

/** A model as the browser sees it: an opaque id, a name and a class. */
export type PickerModel = {
  id: string;
  name: string;
  tier: "top" | "balanced" | "fast";
  free: boolean;
  reasoning: boolean;
  contextLength: number | null;
  /** On the person's own key (bring your own key): their provider bills it. */
  own?: boolean;
  /** One of Code's modes: several models, each role on its own. */
  mode?: boolean;
  /** What a mode's models do, shown under its name. */
  description?: string;
};

type Group = { label: string; models: PickerModel[] };

const TIER_LABELS: Array<[PickerModel["tier"], string]> = [
  ["top", "Top"],
  ["balanced", "Ausgewogen"],
  ["fast", "Schnell"],
];

export function groupModels(
  models: readonly PickerModel[],
  query: string,
  options: {
    /** The short list shown first; the rest only through search or "all". */
    featured?: readonly string[];
    showAll?: boolean;
    /** Kept in the short list so the current choice is always visible. */
    selected?: string | null;
  } = {},
): Group[] {
  const needle = query.trim().toLowerCase();
  if (needle) {
    const found = models.filter((model) =>
      model.name.toLowerCase().includes(needle),
    );
    return found.length ? [{ label: "Treffer", models: found }] : [];
  }
  // Code's own choices (Osirus Standard, a plan's modes) right under Auto,
  // without a heading, whatever else is shown.
  const modes = models.filter((model) => model.mode);
  const groups = groupSingles(
    models.filter((model) => !model.mode),
    options,
  );
  return modes.length ? [{ label: "", models: modes }, ...groups] : groups;
}

function groupSingles(
  models: readonly PickerModel[],
  options: {
    featured?: readonly string[];
    showAll?: boolean;
    selected?: string | null;
  },
): Group[] {
  const featured = options.featured ?? [];
  if (!options.showAll && featured.length > 0) {
    // The short list: the person's own-key models, the recommended ones,
    // and the current choice. Nothing else until "all" or a search.
    const order = (model: PickerModel) => featured.indexOf(model.id);
    const listed = models
      .filter((model) => featured.includes(model.id))
      .sort((a, b) => order(a) - order(b));
    const chosen = models.filter(
      (model) => model.id === options.selected && !featured.includes(model.id),
    );
    return [
      { label: "Deine Schlüssel", models: listed.filter((m) => m.own) },
      { label: "Empfohlen", models: listed.filter((m) => !m.own) },
      { label: "Deine Wahl", models: chosen },
    ].filter((group) => group.models.length > 0);
  }
  return TIER_LABELS.map(([tier, label]) => ({
    label,
    models: models.filter((model) => model.tier === tier),
  })).filter((group) => group.models.length > 0);
}

function contextLabel(tokens: number | null) {
  if (!tokens) return null;
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  return `${Math.round(tokens / 1000)}K`;
}

export function ModelPicker(props: {
  models: readonly PickerModel[] | null;
  /** Ids of the short list shown first (GET /api/models featuredIds). */
  featured?: readonly string[];
  value: string | null;
  onChange: (id: string) => void;
  disabled?: boolean;
  freeOnly?: boolean;
  error?: string | null;
  /** Null value means Osirus chooses. Sends "" through onChange. */
  allowAuto?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [cursor, setCursor] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listId = useId();

  const selected =
    props.models?.find((model) => model.id === props.value) ?? null;
  const groups = useMemo(
    () =>
      groupModels(props.models ?? [], query, {
        featured: props.featured,
        showAll,
        selected: props.value,
      }),
    [props.models, props.featured, props.value, query, showAll],
  );
  const total = props.models?.filter((model) => !model.mode).length ?? 0;
  const shown = groups.reduce((sum, group) => sum + group.models.length, 0);
  const modeCount = props.models?.filter((model) => model.mode).length ?? 0;
  const canExpand = !query.trim() && !showAll && shown - modeCount < total;
  const flat = useMemo(() => groups.flatMap((group) => group.models), [groups]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    searchRef.current?.focus();
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  const choose = (id: string) => {
    props.onChange(id);
    setOpen(false);
    setQuery("");
    setShowAll(false);
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setCursor((value) => Math.min(value + 1, Math.max(flat.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setCursor((value) => Math.max(value - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = flat[cursor];
      if (target) choose(target.id);
    }
  };

  useEffect(() => {
    if (!open) return;
    document
      .getElementById(`${listId}-${cursor}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [cursor, listId, open]);

  const loading = props.models === null;
  const empty = !loading && (props.models?.length ?? 0) === 0;
  let index = -1;

  return (
    <div className="mp" ref={rootRef} onKeyDown={onKey}>
      <button
        type="button"
        className={cx("mp-trigger", loading && "mp-trigger-loading")}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={props.disabled || loading || empty}
        onClick={() => setOpen((value) => !value)}
        title={selected?.description ?? selected?.name}
      >
        {selected?.reasoning ? (
          <Brain size={14} aria-hidden="true" />
        ) : (
          <Sparkles size={14} aria-hidden="true" />
        )}
        <span className="mp-trigger-name">
          {loading
            ? "Modelle laden…"
            : empty
              ? (props.error ?? "Kein Modell verfügbar")
              : props.allowAuto && !selected
                ? "Auto"
                : selected?.mode
                  ? selected.name.split(" · ")[0]
                  : (selected?.name ?? "Modell wählen")}
        </span>
        <ChevronDown size={14} aria-hidden="true" className="mp-chevron" />
      </button>
      {open ? (
        <div className="mp-pop" role="dialog" aria-label="Modell wählen">
          <label className="mp-search">
            <Search size={14} aria-hidden="true" />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setCursor(0);
              }}
              placeholder={`${total} Modelle durchsuchen`}
              aria-controls={listId}
              aria-activedescendant={
                flat[cursor] ? `${listId}-${cursor}` : undefined
              }
            />
          </label>
          {props.freeOnly ? (
            <p className="mp-note">
              Free-Plan: kostenlose Modelle. Mit einem Abo sind alle Modelle
              frei.
            </p>
          ) : null}
          {props.allowAuto && !query.trim() ? (
            <button
              type="button"
              className={cx("mp-item", !props.value && "mp-item-chosen")}
              onClick={() => choose("")}
            >
              <span className="mp-item-main">
                <span className="mp-item-name">Auto</span>
                <span className="mp-item-meta">Osirus wählt pro Aufgabe</span>
              </span>
              {!props.value ? <Check size={14} aria-hidden="true" /> : null}
            </button>
          ) : null}
          <div
            className="mp-list"
            id={listId}
            role="listbox"
            aria-label="Modelle"
          >
            {groups.length === 0 ? (
              <p className="mp-empty">Kein Modell passt zu „{query}“.</p>
            ) : (
              groups.map((group) => (
                <div
                  key={group.label || "osirus"}
                  className="mp-group"
                  role="group"
                  aria-label={group.label || "Osirus"}
                >
                  {group.label ? (
                    <p className="mp-group-label">{group.label}</p>
                  ) : null}
                  {group.models.map((model) => {
                    index += 1;
                    const position = index;
                    const active = position === cursor;
                    const chosen = model.id === props.value;
                    return (
                      <button
                        type="button"
                        key={model.id}
                        id={`${listId}-${position}`}
                        role="option"
                        aria-selected={chosen}
                        className={cx(
                          "mp-item",
                          active && "mp-item-active",
                          chosen && "mp-item-chosen",
                        )}
                        onMouseEnter={() => setCursor(position)}
                        onClick={() => choose(model.id)}
                      >
                        <span className="mp-item-main">
                          <span className="mp-item-name">{model.name}</span>
                          {model.description ? (
                            <span className="mp-item-meta">
                              {model.description}
                            </span>
                          ) : contextLabel(model.contextLength) ? (
                            <span className="mp-item-meta">
                              {contextLabel(model.contextLength)} Kontext
                            </span>
                          ) : null}
                        </span>
                        <span className="mp-badges">
                          {!model.mode && model.reasoning ? (
                            <span className="mp-badge mp-badge-think">
                              Denkt
                            </span>
                          ) : null}
                          {model.own ? (
                            <span
                              className="mp-badge mp-badge-own"
                              title="Läuft über deinen eigenen API-Schlüssel und zählt nicht aufs Kontingent"
                            >
                              Eigener Schlüssel
                            </span>
                          ) : model.free ? (
                            <span className="mp-badge mp-badge-free">Free</span>
                          ) : null}
                          {chosen ? (
                            <Check size={14} aria-hidden="true" />
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
          {canExpand ? (
            <button
              type="button"
              className="mp-more"
              onClick={() => {
                setShowAll(true);
                setCursor(0);
                searchRef.current?.focus();
              }}
            >
              Alle {total} Modelle anzeigen
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
