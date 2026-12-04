"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PickerModel } from "./model-picker";

// The models the signed-in person may call (GET /api/models) and the
// remembered choice per surface. The last list is kept in this browser for a
// day and shown at once while a fresh one loads: kept per tab for ten
// minutes, a new tab and every first visit showed "Modelle laden…" for
// seconds while the server asked its providers (customer review 2026-12-01).

const CACHE_KEY = "osirus.models.v5";
const CACHE_MS = 24 * 60 * 60 * 1000;
/** Code's choice when Osirus should pick. Not a model id. */
export const AUTO_MODEL = "auto";

export type ModelsPayload = {
  models: PickerModel[];
  /** The short list shown first (at most about ten). */
  featuredIds?: string[];
  defaultId: string | null;
  freeOnly: boolean;
};

function readCache(): ModelsPayload | null {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at: number; value: ModelsPayload };
    if (Date.now() - parsed.at > CACHE_MS) return null;
    return parsed.value;
  } catch {
    return null;
  }
}

function writeCache(key: string, value: ModelsPayload) {
  try {
    window.localStorage.setItem(key, JSON.stringify({ at: Date.now(), value }));
  } catch {
    // private mode
  }
}

function dropCache() {
  try {
    window.localStorage.removeItem(CACHE_KEY);
  } catch {
    // private mode
  }
}

function remembered(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function forget(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // private mode
  }
}

/**
 * The choice for a fresh list: the current one while it is still listed,
 * else the remembered one, else the default. A remembered model that is no
 * longer listed (plan changed, model gone) is forgotten, so it cannot come
 * back with a stale list and break the next start.
 */
export function pickSelection(input: {
  payload: ModelsPayload;
  current: string | null;
  saved: string | null;
  exclude?: string | null;
}): { selected: string | null; forgetSaved: boolean } {
  const listed = (id: string | null): id is string =>
    Boolean(id) &&
    id !== input.exclude &&
    input.payload.models.some((model) => model.id === id);
  const forgetSaved = Boolean(input.saved) && !listed(input.saved);
  if (listed(input.current)) return { selected: input.current, forgetSaved };
  if (listed(input.saved)) return { selected: input.saved, forgetSaved };
  if (listed(input.payload.defaultId))
    return { selected: input.payload.defaultId, forgetSaved };
  const first = input.payload.models.find(
    (model) => model.id !== input.exclude,
  );
  return { selected: first?.id ?? null, forgetSaved };
}

/**
 * The model list and the chosen model for one surface. `storageKey`
 * remembers the choice in this browser. `reload` reads the list again
 * from the server (after the server refused a choice); `exclude` drops a
 * model the server just refused from the choice until the list is fresh.
 */
export function useGatewayModels(
  storageKey: string,
  options: {
    /** Defaults to the nameless list. Code asks for names. */
    endpoint?: string;
    /**
     * A missing or unknown saved id stays on Auto instead of a default
     * model. The server still picks when the run names no model.
     */
    auto?: boolean;
  } = {},
) {
  const [models, setModels] = useState<PickerModel[] | null>(null);
  const [featured, setFeatured] = useState<string[]>([]);
  const [freeOnly, setFreeOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const exclude = useRef<string | null>(null);
  const endpoint = options.endpoint ?? "/api/models";
  const auto = options.auto ?? false;
  const cacheKey = endpoint === "/api/models" ? CACHE_KEY : `${CACHE_KEY}.code`;

  useEffect(() => {
    const controller = new AbortController();
    const apply = (payload: ModelsPayload) => {
      setModels(payload.models);
      setFeatured(payload.featuredIds ?? []);
      setFreeOnly(payload.freeOnly);
      setError(payload.models.length ? null : "Gerade kein Modell erreichbar");
      setSelected((current) => {
        const saved = remembered(storageKey);
        // Auto is the Code default and an explicit choice. An id that left
        // the catalog falls back to it instead of a surprise model.
        if (auto && (saved === null || saved === AUTO_MODEL)) return null;
        const next = pickSelection({
          payload,
          current,
          saved: saved === AUTO_MODEL ? null : saved,
          exclude: exclude.current,
        });
        if (next.forgetSaved) {
          forget(storageKey);
          if (auto) {
            try {
              window.localStorage.setItem(storageKey, AUTO_MODEL);
            } catch {
              // private mode
            }
            return null;
          }
        }
        return next.selected;
      });
    };
    const readNamed = (): ModelsPayload | null => {
      try {
        const raw = window.localStorage.getItem(cacheKey);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { at: number; value: ModelsPayload };
        if (Date.now() - parsed.at > CACHE_MS) return null;
        return parsed.value;
      } catch {
        return null;
      }
    };
    const cached =
      version === 0
        ? endpoint === "/api/models"
          ? readCache()
          : readNamed()
        : null;
    if (cached) apply(cached);
    fetch(endpoint, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const payload = (await response.json()) as ModelsPayload;
        apply(payload);
        writeCache(cacheKey, payload);
      })
      .catch(() => {
        if (controller.signal.aborted || cached) return;
        setModels((current) => current ?? []);
        setError("Modelle nicht erreichbar");
      });
    return () => controller.abort();
  }, [auto, cacheKey, endpoint, storageKey, version]);

  const choose = useCallback(
    (id: string) => {
      exclude.current = null;
      if (auto && (id === AUTO_MODEL || id === "")) {
        setSelected(null);
        try {
          window.localStorage.setItem(storageKey, AUTO_MODEL);
        } catch {
          // private mode
        }
        return;
      }
      setSelected(id);
      try {
        window.localStorage.setItem(storageKey, id);
      } catch {
        // private mode
      }
    },
    [auto, storageKey],
  );

  const reload = useCallback(
    (refused?: string | null) => {
      dropCache();
      try {
        window.localStorage.removeItem(cacheKey);
      } catch {
        // private mode
      }
      if (refused) {
        exclude.current = refused;
        if (remembered(storageKey) === refused) forget(storageKey);
      }
      setVersion((value) => value + 1);
    },
    [cacheKey, storageKey],
  );

  return { models, featured, freeOnly, error, selected, choose, reload };
}
