export class LinkError extends Error {
  constructor(public status: number) {
    super("Link request failed")
  }
}

export async function fetchLongLink(path: string, init: RequestInit) {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  })
  if (!response.ok) {
    const passwordRequired =
      response.status === 401 && response.headers.get("X-Long-Link-Error") === "password_required"
    throw new LinkError(passwordRequired ? 460 : response.status)
  }
  return response
}
