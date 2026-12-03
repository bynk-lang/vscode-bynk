// The deployment diagram, end to end (#265): model → IR → layout → drawing.

import type { DeploymentModel } from "../../deploymentCore";
import type { DeploymentOverlay } from "../../deploymentOverlayCore";
import type { TextMeasurer } from "../measure";
import type { Drawing } from "../viewport";
import { drawDeployment } from "./draw";
import { toDiagram, type DeployDiagram } from "./ir";
import { layoutDeployment, type DeployScene } from "./layout";

export interface DeploymentRender {
  diagram: DeployDiagram;
  scene: DeployScene;
  drawing: Drawing;
}

export async function renderDeployment(
  model: DeploymentModel,
  opts: { measure: TextMeasurer; fontFamily: string },
  overlay?: DeploymentOverlay,
): Promise<DeploymentRender> {
  const diagram = toDiagram(model, overlay);
  const scene = await layoutDeployment(diagram, opts.measure);
  const drawing = drawDeployment(scene, { title: `Deployment diagram: ${model.environment}`, fontFamily: opts.fontFamily });
  return { diagram, scene, drawing };
}
