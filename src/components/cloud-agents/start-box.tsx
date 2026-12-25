"use client";

import { ArrowRight, Cloud } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { CodingPermission } from "@/lib/coding/intent";
import { DEMO_LABEL, DEMO_REPOSITORY } from "@/lib/coding/demo-project";
import type { EffortId } from "@/lib/product/surfaces";
import {
  EXAMPLE_GOALS,
  namesRepository,
  permissionHint,
  placeLabel,
} from "@/lib/cloud-agents/words";
import { ModelPicker } from "../agents-chat/model-picker";
import { useGatewayModels } from "../agents-chat/use-models";
import { EffortField } from "../coding/effort-field";
import { PermissionSwitch } from "../coding/permission-switch";
import { EmptyState } from "../ui/empty-state";
import { ask, useStartKeys } from "./ask";

type Repository = { owner: string; name: string; defaultBranch: string };

const addressOf = ({ owner, name }: Repository) =>
  `https://github.com/${owner}/${name}`;

/** The person's repositories, or in words why there are none to choose. */
function useRepositories() {
  const [state, setState] = useState<{
    repositories: Repository[];
    missing: "github" | "none" | "failed" | null;
  }>({ repositories: [], missing: null });
  useEffect(() => {
    let gone = false;
    void fetch("/api/connectors/github/repos", { cache: "no-store" })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          repositories?: Repository[];
        };
        const repositories = body.ok ? (body.repositories ?? []) : [];
        return {
          repositories,
          missing: body.ok
            ? repositories.length
              ? null
              : ("none" as const)
            : body.error === "not_connected"
              ? ("github" as const)
              : ("failed" as const),
        };
      })
      .catch(() => ({ repositories: [], missing: "failed" as const }))
      .then((found) => {
        if (!gone) setState(found);
      });
    return () => {
      gone = true;
    };
  }, []);
  return state;
}

const BRANCHES_FAILED =
  "Die Branches konnten nicht geladen werden. Wähle das Repository noch einmal.";
const NO_BRANCH =
  "Dieses Repository hat noch keinen Branch. Lege auf GitHub zuerst einen Commit an, etwa mit einer README.";

/** The branches of the chosen repository, its own default branch first. */
function useBranch(repository: Repository | null) {
  const [state, setState] = useState<{
    of: Repository;
    names: string[];
    chosen: string;
    problem: string | null;
  } | null>(null);
  useEffect(() => {
    if (!repository) return;
    let gone = false;
    const { owner, name, defaultBranch } = repository;
    void fetch(
      `/api/connectors/github/branches?owner=${encodeURIComponent(owner)}&name=${encodeURIComponent(name)}`,
      { cache: "no-store" },
    )
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          message?: string;
          branches?: string[];
        };
        const names = body.ok ? (body.branches ?? []) : [];
        return {
          names,
          chosen: names.includes(defaultBranch)
            ? defaultBranch
            : (names[0] ?? ""),
          problem: body.ok
            ? names.length
              ? null
              : NO_BRANCH
            : (body.message ?? BRANCHES_FAILED),
        };
      })
      .catch(() => ({ names: [], chosen: "", problem: BRANCHES_FAILED }))
      .then((found) => {
        if (!gone) setState({ of: repository, ...found });
      });
    return () => {
      gone = true;
    };
  }, [repository]);
  // What was loaded for another repository is not this one's.
  const current = state && state.of === repository ? state : null;
  return {
    names: current?.names ?? [],
    chosen: current?.chosen ?? "",
    problem: current?.problem ?? null,
    choose: (chosen: string) =>
      setState((known) => (known ? { ...known, chosen } : known)),
  };
}

/** A goal, where to work, and how much the agent may do without asking. */
export function StartBox({
  examples,
  onStarted,
}: {
  /** The person has no cloud agent yet: show what one could do. */
  examples: boolean;
  onStarted: () => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [goal, setGoal] = useState("");
  /** Empty: a computer of its own. Else the demo project or a repository. */
  const [place, setPlace] = useState("");
  const { repositories, missing } = useRepositories();
  const repository =
    repositories.find((item) => addressOf(item) === place) ?? null;
  const branch = useBranch(repository);
  const {
    models,
    featured,
    freeOnly,
    error: modelsError,
    selected: model,
    choose: chooseModel,
  } = useGatewayModels("osirus.cloud.model", {
    endpoint: "/api/models/code",
    auto: true,
  });
  const [effort, setEffort] = useState<EffortId | null>(null);
  // On its own computer an agent works through; in somebody's repository it
  // asks until the person says otherwise.
  const [permissions, setPermissions] = useState<{
    own: CodingPermission;
    repository: CodingPermission;
  }>({ own: "autonomous", repository: "ask" });
  const kind = repository ? "repository" : "own";
  const permission = permissions[kind];

  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [started, setStarted] = useState<string | null>(null);
  const keys = useStartKeys();
  // Stops a second click before the button is disabled.
  const busy = useRef(false);

  // A goal that names one of the person's repositories is usually meant for
  // it; on its own computer the agent could only read a public one.
  const named = place
    ? null
    : (repositories.find(({ owner, name }) =>
        namesRepository(goal, `${owner}/${name}`),
      ) ?? null);

  const ready =
    Boolean(goal.trim()) &&
    (!repository || Boolean(branch.chosen)) &&
    !starting;

  const start = async () => {
    if (!ready || busy.current) return;
    busy.current = true;
    setStarting(true);
    setProblem(null);
    setStarted(null);
    const wish = {
      goal: goal.trim(),
      repository: repository
        ? { url: addressOf(repository), branch: branch.chosen }
        : place === DEMO_REPOSITORY
          ? { url: DEMO_REPOSITORY, branch: "main" }
          : null,
      permission,
      model,
      effort,
    };
    const answer = await ask<{ id: string }>("/api/cloud-agents", "POST", {
      requestId: keys.keyFor(wish),
      ...wish,
    });
    busy.current = false;
    setStarting(false);
    if (answer.ok || answer.status !== null) keys.answered();
    if (!answer.ok) return setProblem(answer.message);
    setGoal("");
    setStarted(answer.body.id);
    onStarted();
  };

  return (
    <>
      <form
        className="code-composer ca-box ca-start"
        aria-label="Neuer Cloud Agent"
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        {problem ? (
          <p className="composer-error" role="alert">
            {problem}
          </p>
        ) : null}
        <label className="sr-only" htmlFor="ca-goal">
          Ziel
        </label>
        <textarea
          id="ca-goal"
          ref={box}
          className="composer-input"
          rows={3}
          maxLength={20_000}
          value={goal}
          placeholder="Was soll dein Cloud Agent erledigen?"
          onChange={(event) => setGoal(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void start();
            }
          }}
        />
        {named ? (
          <p className="ca-hint">
            Das klingt nach Arbeit in {placeLabel(addressOf(named))}.{" "}
            <button
              type="button"
              className="ca-text-button"
              onClick={() => setPlace(addressOf(named))}
            >
              Dort arbeiten
            </button>
          </p>
        ) : null}
        <div className="coding-picks">
          <label>
            Arbeitsort
            <select
              aria-label="Arbeitsort"
              value={place}
              onChange={(event) => setPlace(event.target.value)}
            >
              <option value="">{placeLabel(null)}</option>
              <option value={DEMO_REPOSITORY}>{DEMO_LABEL}</option>
              {repositories.map((item) => (
                <option key={addressOf(item)} value={addressOf(item)}>
                  {item.owner}/{item.name}
                </option>
              ))}
            </select>
          </label>
          {repository ? (
            <label>
              Branch
              <select
                aria-label="Branch"
                value={branch.chosen}
                disabled={!branch.names.length}
                onChange={(event) => branch.choose(event.target.value)}
              >
                {branch.names.length ? null : (
                  <option value="">
                    {branch.problem ? "Kein Branch" : "Lädt …"}
                  </option>
                )}
                {branch.names.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className="coding-model">
            <span className="coding-model-label">Modell</span>
            <ModelPicker
              models={models}
              featured={featured}
              value={model}
              onChange={chooseModel}
              freeOnly={freeOnly}
              error={modelsError}
              allowAuto
            />
          </div>
          <EffortField chosen={effort} suggestion={null} onChoose={setEffort} />
        </div>
        {branch.problem ? (
          <p className="field-error" role="alert">
            {branch.problem}
          </p>
        ) : missing === "github" ? (
          <p className="ca-hint">
            Er soll in deinen Repositories arbeiten?{" "}
            <Link href={"/app/connections" as Route}>GitHub verbinden</Link>
          </p>
        ) : missing === "none" ? (
          <p className="ca-hint">
            Für deine GitHub-Verbindung ist noch kein Repository freigegeben.{" "}
            <Link href={"/app/connections" as Route}>Verbindung ansehen</Link>
          </p>
        ) : null}
        <div className="composer-bar">
          <PermissionSwitch
            value={permission}
            hintFor={(id) => permissionHint(id, place || null)}
            onChange={(next) =>
              setPermissions((known) => ({ ...known, [kind]: next }))
            }
          />
          <div className="code-actions">
            <button
              type="submit"
              className="btn btn-sm btn-primary"
              disabled={!ready}
              aria-busy={starting}
            >
              {starting ? "Startet …" : "Starten"}
            </button>
          </div>
        </div>
        <p className="ca-hint">{permissionHint(permission, place || null)}</p>
      </form>
      {started ? (
        <p className="notice ca-started" role="status">
          <Cloud size={16} aria-hidden="true" />
          <span>
            Dein Cloud Agent ist unterwegs. Du kannst die Seite schließen.{" "}
            <Link href={`/app/cloud/${started}` as Route}>Zuschauen</Link>
          </span>
        </p>
      ) : null}
      {examples ? (
        <EmptyState icon={Cloud} title="Noch ist kein Cloud Agent unterwegs">
          <p>Beschreib oben ein Ziel oder fang mit einem Beispiel an.</p>
          <ul className="ca-examples" aria-label="Beispiele">
            {EXAMPLE_GOALS.map((example) => (
              <li key={example.label}>
                <button
                  type="button"
                  className="ca-example"
                  onClick={() => {
                    setGoal(example.goal);
                    setPlace(example.repository ?? "");
                    box.current?.focus();
                  }}
                >
                  <span className="ca-example-title">
                    {example.label}
                    <ArrowRight size={14} aria-hidden="true" />
                  </span>
                  <span className="subtle">{example.goal}</span>
                </button>
              </li>
            ))}
          </ul>
        </EmptyState>
      ) : null}
    </>
  );
}
