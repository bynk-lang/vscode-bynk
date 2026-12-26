// The answer of `bynk/boundaryUses` (bynk-lang/bynk#3688, v0.878.0;
// `bynk-lsp/src/boundary_uses_request.rs`): for one declared type, every event,
// agent class and `on call` service whose shape reaches it, changed or not.

import type { CdLoc } from "./contractDiffTypes";

export interface BoundaryEntry {
  unit: string;
  /** The event's or the agent class's name. */
  name: string;
  /** Where the type sits, in the lock's path syntax (`lines[].item`). */
  paths: string[];
  /** Absent when there is no readable lock. */
  standing?: "unchanged" | "changed" | "notLocked";
  lockedVersion?: number;
  loc: CdLoc | null;
}

export interface BoundaryService {
  context: string;
  service: string;
  /** `param:<name><path>` or `return<path>`. */
  positions: string[];
  /** One per environment whose push recorded contracts. */
  deployed: { environment: string; standing: "unchanged" | "changed" | "notDeployed" }[];
  loc: CdLoc | null;
}

export interface BoundaryUses {
  /** The type's qualified name. */
  type: string;
  lock: "absent" | "unreadable" | "read";
  ledger: "absent" | "unreadable" | "read";
  events: BoundaryEntry[];
  agents: BoundaryEntry[];
  services: BoundaryService[];
}
