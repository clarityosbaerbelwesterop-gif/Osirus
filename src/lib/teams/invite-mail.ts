import "server-only";
import { sendMail } from "../mail/send";
import { INVITATION_DAYS } from "./types";

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

/**
 * Send an invitation's link to the address the admin typed, when they asked
 * for it and mail is configured. The words are ours; from the team come only
 * its name and who invites.
 */
export async function sendInvitationMail(input: {
  to: string;
  link: string;
  teamName: string;
  invitedBy: string | null;
}): Promise<boolean> {
  const team = oneLine(input.teamName);
  const who = input.invitedBy ? oneLine(input.invitedBy) : null;
  const result = await sendMail({
    to: [input.to],
    subject: "Einladung in ein Team bei Osirus",
    text: [
      "Hallo,",
      "",
      who
        ? `${who} lädt dich in das Team „${team}“ bei Osirus ein.`
        : `Du bist in das Team „${team}“ bei Osirus eingeladen.`,
      "",
      "Mit diesem Link nimmst du an:",
      input.link,
      "",
      `Er gilt ${INVITATION_DAYS} Tage und für eine Person. Du brauchst ein Konto bei Osirus; hast du noch keins, leg es an und öffne den Link danach noch einmal.`,
      "",
      "Kennst du das Team nicht, ignoriere diese Mail einfach.",
      "",
      "Osirus",
    ].join("\n"),
  });
  return result.sent;
}
