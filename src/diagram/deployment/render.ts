// The deployment diagram, end to end (#265): model → IR → layout → drawing.

import type { DeploymentModel } from "../../deploymentCore";
import type { DeploymentOverlay } from "../../deploymentOverlayCore";
import type { TextMeasurer } from "../measure";
import type { Drawing } from "../viewport";
import { drawDeployment } from "./draw";
import { toDiagram, type DeployDiagram, type DiagramOptions } from "./ir";
import { layoutDeployment, type DeployScene } from "./layout";

export interface DeploymentRender {
  diagram: DeployDiagram;
  scene: DeployScene;
  drawing: Drawing;
}

export async function renderDeployment(
  model: DeploymentModel,
  opts: { measure: TextMeasurer; fontFamily: string; revealable?: ReadonlySet<string> },
  overlay?: DeploymentOverlay,
  diagramOpts: DiagramOptions = {},
): Promise<DeploymentRender> {
  const diagram = toDiagram(model, overlay, diagramOpts);
  const scene = await layoutDeployment(diagram, opts.measure);
  const drawing = drawDeployment(scene, { title: `Deployment diagram: ${model.environment}`, fontFamily: opts.fontFamily, revealable: opts.revealable });
  return { diagram, scene, drawing };
}
