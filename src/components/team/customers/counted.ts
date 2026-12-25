/** 1 Kontakt, 1.100 Kontakte; never cut between the number and the word. */
export const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("de-DE")}\u00a0${count === 1 ? one : many}`;
