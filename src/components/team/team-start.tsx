import {
  ListChecks,
  Sparkles,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  MIN_TEAM_SEATS,
  SEAT_PRICE_EUR,
  TEAM_PLAN_LABEL,
  type TeamPlan,
} from "@/lib/billing/team-plans";
import { PageFrame } from "../shell/page-frame";
import { CreateTeamForm } from "./create-team-form";
import { JoinForm } from "./join-form";

const POINTS: { icon: LucideIcon; title: string; text: string }[] = [
  {
    icon: Users,
    title: "Alle an einem Ort",
    text: "Wer bei euch arbeitet, ist Mitglied: mit Rolle und Funktion, eingeladen über einen Link.",
  },
  {
    icon: ListChecks,
    title: "Aufgaben, die alle sehen",
    text: "Wer macht was, bis wann und wie steht es? Der Verlauf hält fest, wer was getan hat.",
  },
  {
    icon: Sparkles,
    title: "Vertretung durch die KI",
    text: "Ist jemand weg, arbeitet die KI an den offenen Aufgaben: Sie hinterlässt Berichte oder gibt sie vorbereitet an jemanden aus dem Team.",
  },
  {
    icon: Wallet,
    title: "Ein Abo für alle",
    text: "Bezahlt wird je Platz und Monat. Jeder Platz bringt den vollen Plan mit, in Agents, Bots und Code.",
  },
];

/** The hub before a person is in a team: what it is, start one, or join. */
export function TeamStart({
  offered,
  invitation,
  plan,
}: {
  /** The team plans can be booked by this person. */
  offered: boolean;
  invitation?: ReactNode;
  /** The plan this person chose on the pricing page. */
  plan?: TeamPlan | null;
}) {
  return (
    <PageFrame
      title="Team"
      lede="Der gemeinsame Arbeitsplatz für deine Firma. Privates bleibt privat: Eigene Chats, Bots, Projekte und API-Schlüssel sieht niemand aus dem Team."
    >
      <div className="team-page">
        {invitation}
        <ul className="team-points">
          {POINTS.map((point) => (
            <li key={point.title}>
              <point.icon size={18} aria-hidden="true" />
              <p className="team-point-title">{point.title}</p>
              <p>{point.text}</p>
            </li>
          ))}
        </ul>
        <div className="team-start">
          <section
            className="card settings-group"
            aria-labelledby="create-heading"
          >
            <h2 id="create-heading">Team anlegen</h2>
            {offered ? (
              <>
                <p className="subtle">
                  {`${plan ? `Dein gewählter Plan: ${TEAM_PLAN_LABEL[plan]}. ` : ""}Du leitest das Team und buchst die Plätze: ${TEAM_PLAN_LABEL.team} kostet ${SEAT_PRICE_EUR.team} €, ${TEAM_PLAN_LABEL.business} ${SEAT_PRICE_EUR.business} € je Platz und Monat, ab ${MIN_TEAM_SEATS} Plätzen.`}
                </p>
                <CreateTeamForm plan={plan} />
              </>
            ) : (
              <p className="subtle">
                Team und Business sind gerade nicht buchbar. Bitte versuch es
                später noch einmal.
              </p>
            )}
          </section>
          <section
            className="card settings-group"
            aria-labelledby="join-heading"
          >
            <h2 id="join-heading">Einem Team beitreten</h2>
            <JoinForm />
          </section>
        </div>
      </div>
    </PageFrame>
  );
}
