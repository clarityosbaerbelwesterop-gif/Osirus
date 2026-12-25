/** The previews of the team's channels (channel-fixtures.tsx). */
export const CHANNEL_SURFACES = [
  "team-channels",
  "team-channels-empty",
  "team-channels-history",
  "team-channels-archived",
  "team-channels-long",
] as const;
export type ChannelSurface = (typeof CHANNEL_SURFACES)[number];

export const isChannelSurface = (surface: string): surface is ChannelSurface =>
  (CHANNEL_SURFACES as readonly string[]).includes(surface);
