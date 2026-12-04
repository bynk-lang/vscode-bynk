// #220: what the host embeds for the domain model page (`window.__BYNK_DOMAIN_MODEL__`).
// The host sends the server's answer as it came (`bynk/typeModel`) and the page reads it
// with `parseTypeModel`, which bounds and validates it; or a notice when there is nothing to
// draw (a server that cannot answer, no analysis yet, a failed request), which the page
// shows as a banner with the toolbar's Refresh beside it.

export type DomainPayload =
  | { kind: "answer"; answer: unknown }
  | { kind: "notice"; message: string };
