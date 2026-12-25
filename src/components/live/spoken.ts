// A few words do something at once when they are said while Osirus works.
// Everything else is a correction. An approval is never given by voice: a
// video in the background could say "ja" as well.

export type SpokenOrder = "stop" | "take" | "give" | "yes";

const ORDERS: [SpokenOrder, RegExp][] = [
  ["stop", /^(osirus )?(stopp?|halt|anhalten|abbrechen|hör auf)( osirus)?$/],
  [
    "take",
    /^(ich übernehme|übernehmen|lass mich( mal)?|ich mache? das( selbst)?)$/,
  ],
  ["give", /^(mach )?weiter( mit osirus)?$|^(du kannst )?weitermachen$/],
  [
    "yes",
    /^(ja|ja bitte|ja mach( das)?|mach das|okay|ok|freigeben|freigegeben|erlauben|erlaubt)$/,
  ],
];

export function spokenOrder(words: string): SpokenOrder | null {
  const plain = words
    .toLowerCase()
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return ORDERS.find(([, pattern]) => pattern.test(plain))?.[0] ?? null;
}
