import type {
  ChannelsView,
  ChannelView,
  MessageView,
  RoomView,
} from "@/lib/teams/channel-types";
import type { MemberView, TeamView } from "@/lib/teams/types";
import type { ChannelSurface } from "./channel-surfaces";

// A workshop talking, for the previews and the browser tests. No component
// is imported here: the tests build their own server from the same data.

export const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const LEA = id(1);
export const ADAM = id(2);
export const MIA = id(3);
export const TARIK = id(4);
/** Wrote here once and is in the team no more. */
const FORMER = id(9);

export const GENERAL = id(500);
export const PURCHASING = id(501);

const TEAM: TeamView = {
  id: id(100),
  name: "Nordlicht Möbelwerkstatt GmbH",
  plan: "business",
  seats: 6,
  state: "active",
  members: 4,
  periodEnd: "2099-01-20T09:00:00.000Z",
  cancelAtPeriodEnd: false,
  subscriptionLive: true,
  me: { userId: LEA, role: "owner", seated: true },
};

const member = (
  userId: string,
  name: string,
  role: MemberView["role"] = "member",
): MemberView => ({
  userId,
  name,
  email: null,
  role,
  jobTitle: null,
  joinedAt: "2026-11-02T08:00:00.000Z",
  seated: true,
});

const MEMBERS = [
  member(LEA, "Lea Nordmann", "owner"),
  member(ADAM, "Adam Wegener", "admin"),
  member(MIA, "Mia Sommerfeld-Hagenbuch"),
  member(TARIK, "Tarik Aydin"),
];

const channel = (
  channelId: string,
  name: string,
  rest: Partial<ChannelView> = {},
): ChannelView => ({
  id: channelId,
  name,
  purpose: "",
  general: false,
  createdBy: ADAM,
  archived: false,
  unread: 0,
  mentions: 0,
  ...rest,
});

const ARCHIVED = channel(id(504), "Messe 2025", { archived: true });
const CHANNELS = [
  channel(GENERAL, "Allgemein", {
    purpose: "Was das ganze Team angeht",
    general: true,
    createdBy: null,
    unread: 3,
    mentions: 1,
  }),
  channel(PURCHASING, "Einkauf", {
    purpose: "Holz, Beschläge, Lacke",
    unread: 3,
  }),
  channel(id(502), "Kundentermine"),
  channel(id(503), "Werkstatt", { unread: 1, mentions: 1 }),
  ARCHIVED,
];

const MINUTE = 60_000;
const HOUR = 60;

/** Position n in the channel, written so many minutes ago. */
export const message = (
  n: number,
  authorId: string | null,
  minutesAgo: number,
  body: string,
  { now = new Date(), ...rest }: Partial<MessageView> & { now?: Date } = {},
): MessageView => ({
  id: id(1_000 + n),
  channelId: GENERAL,
  threadId: null,
  position: n,
  changed: n,
  authorId,
  answer: null,
  body,
  everyone: false,
  key: null,
  createdAt: new Date(now.getTime() - minutesAgo * MINUTE).toISOString(),
  edited: false,
  deleted: false,
  thread: null,
  task: null,
  ...rest,
});

const ANSWER = `Bis Freitag sind im Team noch **drei Aufgaben** offen:

1. Angebot für Familie Petersen vorbereiten, fällig morgen
2. Reklamation Küchenfront beantworten, seit zwei Tagen überfällig
3. Abnahme Einbauschrank Lindenweg, blockiert

Mia ist noch bis zum 6. Januar abwesend. Der Messestand liegt bei ihr und hat bis zum 15. Januar Zeit.`;

/** The answers below the question to the AI. */
export const threadFixture = (now: Date): MessageView[] => [
  message(41, LEA, 4 * HOUR - 1, ANSWER, {
    now,
    threadId: id(1_040),
    answer: "done",
  }),
  message(42, TARIK, 3 * HOUR, "Die Reklamation übernehme ich.", {
    now,
    threadId: id(1_040),
  }),
];

const conversation = (now: Date): MessageView[] => [
  message(
    10,
    ADAM,
    28 * HOUR,
    "Guten Morgen zusammen. Die Eichenplatten kommen **am 8. Januar**, nicht mehr vor Weihnachten.",
    { now },
  ),
  message(
    11,
    ADAM,
    28 * HOUR - 2,
    "Ich habe beim Händler nachgefragt, ob wenigstens die Tischplatte für Petersen früher geht.",
    { now },
  ),
  message(
    20,
    TARIK,
    27 * HOUR,
    "Danke dir! Dann ziehe ich den Einbauschrank im Lindenweg vor.",
    { now },
  ),
  message(
    30,
    FORMER,
    26 * HOUR,
    "Der Schlüssel fürs Lager liegt jetzt im Büro, oberste Schublade.",
    { now },
  ),
  message(40, LEA, 4 * HOUR, "@Osirus was ist bis Freitag noch offen?", {
    now,
    thread: {
      answers: 2,
      last: 42,
      lastAt: new Date(now.getTime() - 3 * HOUR * MINUTE).toISOString(),
      working: false,
      unanswered: false,
    },
  }),
  message(
    50,
    MIA,
    2 * HOUR,
    "Frau Petersen fragt nach einem Termin für die Abnahme. Möglich wären:\n\n- Montag ab 10 Uhr\n- Mittwoch ganztägig",
    {
      now,
      task: {
        id: id(201),
        title: "Abnahme bei Familie Petersen abstimmen",
        state: "in_progress",
        assigneeId: LEA,
      },
    },
  ),
  message(
    60,
    TARIK,
    40,
    "@Lea Nordmann der Lack für die Küchenfront ist da. Soll ich heute noch anfangen?",
    { now },
  ),
  message(
    61,
    ADAM,
    30,
    "Neue Preise für Platten, mehr steht unter https://nordlicht.example/preise\n\n```\nEiche 40 mm   189 €/m²\nEsche 40 mm   164 €/m²\n```",
    { now, edited: true },
  ),
  message(62, ADAM, 29, "", { now, deleted: true }),
  message(
    63,
    TARIK,
    4,
    "Wer hat den Akkuschrauber?\nIch brauche ihn um drei im Lindenweg.",
    { now },
  ),
];

/** Three pages of a busy channel, the newest at the end. */
export const historyFixture = (now: Date): MessageView[] =>
  Array.from({ length: 130 }, (_, index) => {
    const n = index + 1;
    return message(
      n,
      [ADAM, TARIK, LEA, MIA][Math.floor(index / 3) % 4]!,
      (130 - n) * 35 + 3,
      `Eintrag ${n}. ${"Das Maß stimmt, die Tür passt. ".repeat((n * 7) % 5)}`.trim(),
      { now },
    );
  });
/** So many come with a page, as from channel-store.ts. */
const PAGE = 50;

const LONG_NAME = "Maximiliane-Alexandra Sommerfeld-Hagenbuch-Wintersteiner";
const LONG_CHANNEL = channel(
  id(510),
  "Großbaustelle Donaudampfschifffahrtsgesellschaftsgebäude 2027",
  {
    purpose:
      "Alles zum Umbau im dritten und vierten Obergeschoss: Türen, Treppen, Einbauschränke, Liefertermine, Abnahmen und die Absprachen mit der Bauleitung vor Ort",
    unread: 100,
    mentions: 12,
  },
);
const longTalk = (now: Date) => [
  message(
    10,
    MIA,
    90,
    `Der Link zur Ausschreibung: https://nordlicht.example/${"ausschreibung-".repeat(14)}ende`,
    { now, channelId: LONG_CHANNEL.id },
  ),
  message(
    11,
    MIA,
    89,
    `${"Rindfleischetikettierungsüberwachungsaufgabenübertragungsgesetz".repeat(3)}\n\n| Raum | Tür | Maß | Oberfläche | Liefertermin | Bemerkung |\n| --- | --- | --- | --- | --- | --- |\n| 3.01 | links | 88 × 211 | Eiche geölt | 8. Januar | mit Lichtausschnitt |`,
    { now, channelId: LONG_CHANNEL.id },
  ),
  message(12, TARIK, 20, `@${LONG_NAME} passt für mich.`, {
    now,
    channelId: LONG_CHANNEL.id,
  }),
];

export type ChannelFixtureData = {
  team: TeamView;
  start: ChannelsView;
  channel: ChannelView;
  room: RoomView;
};

export function channelFixture(
  surface: ChannelSurface,
  now = new Date(),
): ChannelFixtureData {
  const made = (
    open: ChannelView,
    messages: MessageView[],
    readTo: number,
    { members = MEMBERS, earlier = false, wasAway = false } = {},
  ): ChannelFixtureData => ({
    team: TEAM,
    start: {
      rev: 130,
      channels: [...CHANNELS.filter((one) => one.id !== open.id), open],
      people: {
        members,
        absences: [
          { userId: MIA, until: "2099-01-06", cover: "handover", coverId: LEA },
        ],
      },
    },
    channel: open,
    room: {
      channelId: open.id,
      rev: 130,
      readTo,
      wasAway,
      messages,
      earlier,
      later: false,
      answered: [],
      target: null,
    },
  });
  switch (surface) {
    case "team-channels":
      return made(CHANNELS[0]!, conversation(now), 55, { wasAway: true });
    case "team-channels-empty":
      return made({ ...CHANNELS[0]!, unread: 0, mentions: 0 }, [], 0);
    case "team-channels-archived":
      return made(
        ARCHIVED,
        conversation(now)
          .slice(0, 4)
          .map((one) => ({ ...one, channelId: ARCHIVED.id })),
        100,
      );
    case "team-channels-long":
      return made(LONG_CHANNEL, longTalk(now), 11, {
        wasAway: true,
        members: MEMBERS.map((one) =>
          one.userId === MIA ? { ...one, name: LONG_NAME } : one,
        ),
      });
    case "team-channels-history":
      return made(
        { ...CHANNELS[0]!, unread: 0, mentions: 0 },
        historyFixture(now).slice(-PAGE),
        130,
        { earlier: true },
      );
  }
}
