/** One write to the API: whether it went through, and what came back. */
export async function send(url: string, method: string, body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  const payload = (await response?.json().catch(() => ({}))) as
    { error?: string; url?: string } | undefined;
  return {
    ok: Boolean(response?.ok),
    error: payload?.error,
    url: payload?.url,
  };
}
