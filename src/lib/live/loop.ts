import "server-only";
import { randomUUID } from "node:crypto";
import type { ProductIdentity } from "../auth/bootstrap";
import type { SandboxDriver, SandboxHandle } from "../sandbox/driver";
import type { HandoverReason, Step } from "./action";
import type { Decide } from "./decide";
import { limitReached } from "./limits";
import {
  AddressRefused,
  findMachine,
  machineName,
  MachineGone,
  order,
  removeMachine,
  startMachine,
  type Command,
  type Manner,
  type Order,
} from "./machine";
import { pageOf, type Page, type Reply } from "./page";
import {
  handoverFor,
  outcomeOf,
  planHeld,
  planStep,
  quote,
  type Deal,
  type Plan,
} from "./plan";
import { REMEMBERED } from "./prompt";
import {
  addCost,
  beginStep,
  claimStart,
  endSession,
  endsAt,
  finishTask,
  loadSession,
  machineReady,
  machineStays,
  machineUntil,
  recordStep,
  takeApproved,
  takeLease,
  viewOf,
  waitForPerson,
  type LiveRow,
  type LogEntry,
  type Pending,
} from "./store";
import type { EndReason, LiveEvent } from "./view";
import { HANDOVER_SENTENCES } from "./words";

// The loop of one session: look, decide on one step, check it, carry it out,
// look again. It runs inside the request that streams to the screen, in
// slices; the next request goes on from the row. Whatever the person says
// moves the row's revision, and every write here only counts for the
// revision it was made for (store.ts), so a word of the person always comes
// before the next step.

export const PACE = {
  /** While the model decides: whether the person has said something. */
  word: 400,
  /** Waiting for the person. */
  rest: 500,
  /** Pictures while the person steers; slower when nothing moves. */
  view: 800,
  idleView: 2_000,
  /** Osirus goes on this long when the connection is gone. */
  alone: 60_000,
  /** A finished session keeps its computer this long for a follow-up. */
  after: 180_000,
  /** The computer ends by itself this long after the last sign of life. */
  leash: 300_000,
  /** ... and at the latest this long after the session's time. */
  grace: 60_000,
};
export type Pace = typeof PACE;

export type LiveDeps = {
  identity: ProductIdentity;
  driver: SandboxDriver;
  decide: Decide;
  emit: (event: LiveEvent) => void;
  /** Aborted when nobody listens any more. */
  gone: AbortSignal;
  /** When this request hands over to the next one. */
  until: number;
  pace?: Partial<Pace>;
};

const pause = (ms: number) =>
  new Promise<null>((done) => setTimeout(() => done(null), ms));
const onSite = (url: string) => /^https?:/i.test(url);

const STUCK =
  "Osirus kommt hier nicht weiter: Derselbe Schritt ändert nichts. Wie soll es weitergehen?";
const NO_ANSWER =
  "Osirus kann gerade nicht überlegen. Versuch es gleich noch einmal.";
const PLAN_PAYS =
  "Dein eigener Schlüssel antwortet nicht. Es geht mit dem Budget deines Plans weiter.";

/** Runs the session until it ends, the slice is over or nobody is there. */
export async function runLive(id: string, deps: LiveDeps): Promise<void> {
  const taken = await takeLease(deps.identity, id);
  if (!taken) {
    const row = await loadSession(deps.identity, id);
    if (row) deps.emit({ type: "session", session: viewOf(row) });
    return deps.emit({ type: "end", again: false });
  }
  await new Run(taken.row, taken.lease, deps).go();
}

type Queued = { revision: number; step: Step };

class Run {
  private readonly name: string;
  private readonly pace: Pace;
  private computer: Promise<SandboxHandle> | null = null;
  /** The last look of Osirus. Null: look before deciding. */
  private seen: Reply | null = null;
  /** A computer this run has started and that has opened nothing yet. */
  private blank = false;
  private joined = false;
  /** What has happened and is not written down yet. */
  private facts: LogEntry[] = [];
  /** A step that follows from the last one, without asking the model. */
  private queued: Queued | null = null;
  private tries = new Map<string, number>();
  private triesFor = 0;
  /** The last picture, for the model when it has not changed. */
  private image: string | null = null;
  private shown = "";
  private lines = "";
  private said = "";
  private acts = 0;
  private stillViews = 0;
  private goneAt: number | null = null;
  private restsSince: number | null = null;
  private toldPlanPays = false;

  constructor(
    private row: LiveRow,
    private readonly lease: string,
    private readonly deps: LiveDeps,
  ) {
    this.name = machineName(deps.identity.userId, row.id);
    this.pace = { ...PACE, ...deps.pace };
    const left = () => {
      this.goneAt ??= Date.now();
    };
    if (deps.gone.aborted) left();
    else deps.gone.addEventListener("abort", left, { once: true });
  }

  async go() {
    let again = false;
    try {
      again = await this.rounds();
    } finally {
      // A computer that is still starting is never left without its row.
      await this.computer?.catch(() => undefined);
      this.deps.emit({ type: "end", again });
    }
  }

  /** True: the slice is over and the next request goes on. */
  private async rounds() {
    for (;;) {
      const row = await loadSession(this.deps.identity, this.row.id);
      if (!row) return false;
      this.row = row;
      this.show(row);
      if (row.ended_at || row.lease !== this.lease) return false;
      const ends = endsAt(row);
      try {
        if (ends !== null && Date.now() >= ends) await this.end("time");
        else if (Date.now() >= this.deps.until) return true;
        else if (!(await this.round())) return false;
      } catch (error) {
        if (!(error instanceof MachineGone)) throw error;
        await this.end("gone");
      }
    }
  }

  /** One turn of the loop. False: nobody is there. */
  private async round(): Promise<boolean> {
    const { row } = this;
    if (row.machine !== "ready" && !this.computer) {
      if (
        row.machine === "none" &&
        (await claimStart(this.deps.identity, row.id))
      )
        this.start();
      // Another request is starting it, or has just done so.
      else await pause(this.pace.rest);
      return true;
    }
    if (!this.joined) {
      this.joined = true;
      if (!this.blank) await this.look();
    }
    await this.tend();
    if (row.control === "person") return this.watchPerson();
    if (row.pending || row.result !== null) return this.rest();
    this.restsSince = null;
    if (this.goneAt !== null && Date.now() - this.goneAt > this.pace.alone)
      return false;
    if (row.approved) {
      const { id, deal, accept } = row.approved;
      if (await takeApproved(this.deps.identity, this.holder(), id))
        await this.carryOut(deal, { allow: true, accept });
      return true;
    }
    const step = await this.nextStep();
    if (step) await this.take(step);
    return true;
  }

  // ------------------------------------------------------------- waiting

  private async rest() {
    if (this.goneAt !== null) return false;
    if (this.row.result !== null) {
      this.restsSince ??= Date.now();
      if (Date.now() - this.restsSince > this.pace.after) {
        await this.end("idle");
        return true;
      }
    }
    await pause(this.pace.rest);
    return true;
  }

  private async watchPerson() {
    if (this.goneAt !== null) return false;
    this.seen = null;
    this.blank = false;
    this.facts = [];
    const reply = await this.order({ do: "look" }, { by: "person" });
    this.stillViews = reply.same ? this.stillViews + 1 : 0;
    this.picture(reply);
    await pause(this.stillViews > 8 ? this.pace.idleView : this.pace.view);
    return true;
  }

  // ------------------------------------------------------------ deciding

  /** The next step, or null when the round is over without one. */
  private async nextStep(): Promise<Step | null> {
    const { identity, decide, emit } = this.deps;
    const queued = this.queued;
    this.queued = null;
    if (queued?.revision === this.row.revision) return queued.step;

    const { row } = this;
    const limit = limitReached(
      { steps: row.max_steps, costUsd: row.max_cost_usd },
      { steps: row.steps, costUsd: row.cost_usd, endsAt: endsAt(row) },
      Date.now(),
    );
    if (limit) {
      await this.end(limit);
      return null;
    }
    if (!this.seen && !this.blank && !(await this.look())) return null;
    const notes = this.facts.splice(0);
    const begun = await beginStep(identity, this.holder(), notes);
    if (!begun) {
      this.facts.unshift(...notes);
      return null;
    }
    this.row = begun;
    emit({ type: "thinking" });

    const page = this.page();
    const decision = await this.unlessSpoken((signal) =>
      decide(
        {
          goal: begun.goal,
          notes: begun.log.flatMap(({ by, note }) =>
            note ? [{ by, note }] : [],
          ),
          page,
          image: page ? this.image : null,
          stepsLeft: begun.max_steps - begun.steps + 1,
        },
        signal,
      ),
    );
    if (!decision) return null;
    if (decision.costUsd > 0)
      await addCost(identity, begun.id, decision.costUsd);
    if (!decision.ok) {
      if (decision.code === "quota") await this.end("quota");
      else
        await this.wait({
          type: "question",
          text: decision.message ?? NO_ANSWER,
          retry: true,
        });
      return null;
    }
    if (decision.refused && !this.toldPlanPays) {
      this.toldPlanPays = true;
      this.facts.push({ by: "osirus", text: PLAN_PAYS });
    }
    const { step } = decision;
    if (step.remember) this.note(REMEMBERED + quote(step.remember, 300));
    return step;
  }

  /** Drops the work the moment the person says something. */
  private async unlessSpoken<T>(work: (signal: AbortSignal) => Promise<T>) {
    const stop = new AbortController();
    const running = work(stop.signal).then((value) => ({ value }));
    running.catch(() => undefined);
    for (;;) {
      const done = await Promise.race([running, pause(this.pace.word)]);
      if (done) return done.value;
      const now = await loadSession(this.deps.identity, this.row.id).catch(
        () => this.row,
      );
      if (
        !now ||
        now.ended_at ||
        now.lease !== this.lease ||
        now.revision !== this.row.revision
      ) {
        stop.abort();
        return null;
      }
    }
  }

  private async take(step: Step) {
    switch (step.action) {
      case "done": {
        log("live.done", { steps: this.row.steps });
        const url = this.seen && onSite(this.seen.url) ? this.seen.url : null;
        await finishTask(
          this.deps.identity,
          this.holder(),
          { text: step.result, url },
          this.facts.splice(0),
        );
        return;
      }
      case "ask":
        return this.wait({ type: "question", text: step.question });
      case "handover":
        return this.handOver(step.reason);
    }
    let target = null;
    if ("x" in step && step.x !== undefined && step.y !== undefined) {
      // A bare point of the picture: first ask what lies there.
      const under = await this.order({ do: "inspect", x: step.x, y: step.y });
      if (under.status === "stale") return;
      target = under.target ?? null;
    }
    const { row } = this;
    const words = row.log.flatMap(({ by, note }) =>
      by === "person" && note ? [note] : [],
    );
    await this.follow(
      planStep(step, this.page(), target, {
        personal: row.personal,
        goal: [row.goal, ...words].join("\n"),
      }),
    );
  }

  // ------------------------------------------------------------- acting

  private async follow(plan: Plan): Promise<void> {
    switch (plan.next) {
      case "note":
        return void this.note(plan.note);
      case "handover":
        return this.handOver(plan.reason);
      case "ask":
        return this.wait({
          type: "approval",
          card: plan.card,
          deal: plan.deal,
          ...(plan.accept ? { accept: plan.accept } : {}),
        });
      case "order":
        if (this.repeats(plan.deal) >= 3)
          return this.wait({ type: "question", text: STUCK });
        return this.carryOut(plan.deal, plan);
    }
  }

  /** How often this step has now been taken on this very picture. */
  private repeats({ command }: Deal) {
    if (this.triesFor !== this.row.revision) this.tries.clear();
    this.triesFor = this.row.revision;
    if (command.do === "wait") return 1;
    const key = JSON.stringify([command, this.seen?.hash]);
    const times = (this.tries.get(key) ?? 0) + 1;
    this.tries.set(key, times);
    return times;
  }

  private async carryOut(
    deal: Deal,
    how: { allow: boolean; accept?: string[]; enter?: boolean },
  ): Promise<void> {
    // Only then is it said: a step counts once the computer is there.
    await this.machine();
    const recorded = await recordStep(this.deps.identity, this.holder(), [
      ...this.facts,
      { by: "osirus", text: deal.move.text },
    ]);
    if (!recorded) return;
    this.facts = [];
    this.row = recorded;
    this.show(recorded);
    const act = ++this.acts;
    this.deps.emit({ type: "act", id: act, ...deal.move });

    const before = this.seen;
    const started = Date.now();
    let reply: Reply;
    try {
      reply = await this.order(deal.command, {
        allow: how.allow,
        accept: how.accept,
      });
    } catch (error) {
      if (!(error instanceof AddressRefused)) throw error;
      return void this.note(`${deal.note}: refused, no public website`);
    }
    log("live.step", {
      do: deal.command.do,
      status: reply.status,
      ms: Date.now() - started,
      act: reply.ms?.act ?? 0,
      show: reply.ms?.show ?? 0,
    });
    // The person came first: the computer has not done it.
    if (reply.status === "stale") return;
    this.blank = false;
    this.seen = reply;
    this.picture(reply, act);
    for (const heard of reply.notes)
      this.note(`the page reports: ${quote(heard, 300)}`);

    switch (reply.status) {
      case "ok":
        this.note(`${deal.note}: ${outcomeOf(before, reply)}`);
        if (how.enter && reply.focus?.editable)
          this.queued = {
            revision: recorded.revision,
            step: { action: "key", key: "Enter", final: true },
          };
        return;
      case "held": {
        const page = this.page();
        if (page) return this.follow(planHeld(deal, reply, page, how.accept));
        return void this.note(`${deal.note}: stopped`);
      }
      case "secret":
        return this.handOver(handoverFor(reply.focus?.secret ?? "password"));
      case "moved":
        return void this.note(`${deal.note}: not done, the page has changed`);
      case "unreachable":
        return void this.note(`${deal.note}: the page could not be reached`);
      default:
        return void this.note(`${deal.note}: did not work`);
    }
  }

  private handOver(reason: HandoverReason) {
    return this.wait({
      type: "handover",
      reason,
      text: HANDOVER_SENTENCES[reason],
    });
  }

  private async wait(pending: WithoutId<Pending>) {
    log("live.wait", {
      for: pending.type,
      steps: this.row.steps,
      ...(pending.type === "handover" ? { reason: pending.reason } : {}),
      ...(pending.type === "question" && pending.retry ? { retry: 1 } : {}),
    });
    const notes = this.facts;
    this.facts = [];
    if (pending.type === "question" && !pending.retry)
      notes.push({ by: "osirus", note: `asked: ${quote(pending.text, 400)}` });
    await waitForPerson(
      this.deps.identity,
      this.holder(),
      { ...pending, id: randomUUID() } as Pending,
      notes,
    );
  }

  private note(note: string) {
    this.facts.push({ by: "osirus", note });
  }

  // -------------------------------------------------------- the computer

  private start() {
    this.blank = true;
    this.computer = this.boot();
    // Whoever needs it hears of a failure; nobody else has to.
    this.computer.catch(() => undefined);
  }

  private async boot() {
    const { identity, driver } = this.deps;
    const { id, width, height } = this.row;
    const until = new Date(Date.now() + this.pace.leash);
    const started = Date.now();
    this.say("Dein Cloud-Computer wird vorbereitet.");
    try {
      const machine = await startMachine(driver, this.name, {
        size: { width, height },
        lifetimeMs: this.pace.leash,
        onCreated: () => this.say("Der Browser wird eingerichtet."),
      });
      if (!(await machineReady(identity, id, until)))
        throw new MachineGone("ended_meanwhile");
      log("live.start", { ms: Date.now() - started });
      return machine;
    } catch (error) {
      log("live.start_failed", {
        ms: Date.now() - started,
        error: error instanceof Error ? error.message.slice(0, 80) : "unknown",
      });
      await this.clearAway();
      await endSession(identity, id, "failed");
      throw new MachineGone("start");
    }
  }

  private machine() {
    this.computer ??= findMachine(this.deps.driver, this.name);
    return this.computer;
  }

  /** One order, by Osirus unless it says otherwise. */
  private async order(command: Command, how: Partial<Manner> = {}) {
    const input: Order = {
      ...command,
      by: "osirus",
      word: this.row.revision,
      known: this.shown,
      ...how,
    };
    const machine = await this.machine();
    try {
      return await order(machine, input);
    } catch (error) {
      if (error instanceof AddressRefused) throw error;
      // Too slow, or gone. One look tells: what was ordered may have
      // happened, so it is never simply sent again.
      this.computer = null;
      try {
        const look = await order(await this.machine(), {
          do: "look",
          by: input.by,
          word: input.word,
        });
        return look.status === "stale"
          ? look
          : { ...look, status: "failed" as const };
      } catch {
        throw new MachineGone("no_answer");
      }
    }
  }

  /** False: the person came first. */
  private async look() {
    const reply = await this.order({ do: "look" });
    if (reply.status === "stale") return false;
    this.seen = reply;
    this.picture(reply);
    return true;
  }

  /** The page of the last look; null while nothing is open. */
  private page(): Page | null {
    return this.seen && onSite(this.seen.url) ? pageOf(this.seen) : null;
  }

  /** Keeps the computer while it is needed, never past the session. */
  private async tend() {
    const ends = endsAt(this.row);
    const until = machineUntil(this.row);
    if (ends === null || until === null) return;
    const last = ends + this.pace.grace;
    if (until >= last || until - Date.now() > this.pace.leash / 2) return;
    const next = Math.min(Date.now() + this.pace.leash, last);
    const machine = await this.machine();
    await machine.keepAlive?.(next - until);
    await machineStays(this.deps.identity, this.row.id, new Date(next));
  }

  private clearAway() {
    return removeMachine(this.deps.driver, this.name).catch(() => false);
  }

  private async end(reason: EndReason) {
    const row = await endSession(this.deps.identity, this.row.id, reason);
    if (!row) return;
    this.show(row);
    log("live.end", { reason, steps: row.steps });
    await this.clearAway();
  }

  private holder() {
    return {
      id: this.row.id,
      lease: this.lease,
      revision: this.row.revision,
    };
  }

  // ----------------------------------------------------- what is shown

  private show(row: LiveRow) {
    const session = viewOf(row);
    const lines = JSON.stringify(session);
    if (lines === this.lines) return;
    this.lines = lines;
    this.deps.emit({ type: "session", session });
  }

  private say(text: string) {
    if (text === this.said) return;
    this.said = text;
    this.deps.emit({ type: "starting", text });
  }

  private picture(reply: Reply, after?: number) {
    if (reply.image) this.image = reply.image;
    // The empty page before the first address is no picture to show.
    if (!onSite(reply.url) && !this.shown) return;
    // Said even when nothing is new here: the person's own clicks may have
    // shown other pictures since, and this one stands now.
    const fresh = reply.hash !== this.shown;
    this.shown = reply.hash;
    this.deps.emit({
      type: "frame",
      image: fresh ? (reply.image ?? null) : null,
      hash: reply.hash,
      shot: reply.shot,
      url: reply.url,
      title: reply.title,
      field: reply.field
        ? {
            secret: reply.field.secret !== null,
            multiline: reply.field.multiline,
          }
        : null,
      ...(after === undefined ? {} : { after }),
    });
  }
}

type WithoutId<T> = T extends { id: string } ? Omit<T, "id"> : never;

/** Times and reasons only: never an address, a word or a name. */
const log = (event: string, facts: Record<string, string | number>) =>
  console.info(JSON.stringify({ event, ...facts }));
