import "server-only";

// A bot's cloud computer (owner's request 2026-12-06: a real cloud computer
// with internet, like OpenMausBot's). On a paid plan, and for owners, it
// reaches the whole internet: websites, APIs, git, any package source. On the
// free plan it keeps the package registries only (pip, npm): an open machine
// for every free account would be a proxy for anyone's abuse.

export type ComputerNetwork = "internet" | "registries";

export async function computerNetworkFor(identity: {
  userId: string;
}): Promise<ComputerNetwork> {
  const { hasPaidAccess } = await import("../billing/paid-access");
  return (await hasPaidAccess(identity.userId)) ? "internet" : "registries";
}
