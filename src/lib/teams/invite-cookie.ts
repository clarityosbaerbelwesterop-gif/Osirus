// Someone who opens an invitation without being signed in signs in or signs
// up first, and both end on /app. So that they need not look for the link
// again, its code waits in a cookie: written when they choose to go on,
// read once by /app, removed as soon as the invitation is on the screen,
// gone after an hour in any case.

export const INVITE_COOKIE = "osirus-einladung";
const HOUR = 60 * 60;

function write(value: string, maxAge: number) {
  // Secure only over https, as in ui/preferences: on plain-http localhost
  // the attribute would make the browser drop the cookie.
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${INVITE_COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
}

/** Browser-only: keep an invitation's code across sign-in. */
export function keepInvitation(code: string) {
  write(code, HOUR);
}

/** Browser-only: the invitation has been shown. */
export function forgetInvitation() {
  write("", 0);
}
