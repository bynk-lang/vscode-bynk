// #220: what the host embeds for the domain model page (`window.__BYNK_DOMAIN_MODEL__`).
// The host sends the server's answer as it came (`bynk/typeModel`) and the page reads it
// with `parseTypeModel`, which bounds and validates it; or a notice when there is nothing to
// draw (a server that cannot answer, no analysis yet, a failed request), which the page
// shows as a banner with the toolbar's Refresh beside it.

/** Where the editor's cursor was when the reader ran the command: the page opens on the type there.
 *  `seq` is new for each explicit command, so the page applies a hint once, not on every refresh. */
export interface CursorHint {
  uri: string;
  line: number;
  character: number;
  seq: number;
}

export type DomainPayload =
  | { kind: "answer"; answer: unknown; at?: CursorHint; /** URI schemes, beyond `file:`, a click may open (the web build's files). */ schemes?: string[]; /** `false` where the host has no Show Impact (the web): the page offers none. */ impact?: boolean }
  | { kind: "notice"; message: string };
