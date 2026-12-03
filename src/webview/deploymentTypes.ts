// #265: the deployment diagram page's payload and messages, shared by the host
// (`deploymentDiagram.ts`) and the page (`deployment.ts`).

import type { DeploymentPayload } from "../deploymentDiagramCore";

export type { DeploymentPayload };

/** The host's update into the open page. */
export interface DeploymentUpdate {
  type: "deployment";
  payload: DeploymentPayload;
  /** True while a plan runs, so the page can say so and offer no second one. */
  planning?: boolean;
}
