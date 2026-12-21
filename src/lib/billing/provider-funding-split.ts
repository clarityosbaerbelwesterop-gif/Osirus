/**
 * How an open amount splits between the two providers: by what each
 * served in the last seven days, so the money goes where it is used. With
 * no usage yet, all to OpenRouter, which serves the top models.
 */
export function providerSplit(
  openCents: number,
  spentWeekUsd: { openrouter: number; unorouter: number },
) {
  const openrouter = Math.max(0, spentWeekUsd.openrouter);
  const unorouter = Math.max(0, spentWeekUsd.unorouter);
  const total = openrouter + unorouter;
  const openrouterCents =
    total > 0 ? Math.round((openCents * openrouter) / total) : openCents;
  return {
    openrouterCents,
    unorouterCents: Math.max(0, openCents - openrouterCents),
  };
}
