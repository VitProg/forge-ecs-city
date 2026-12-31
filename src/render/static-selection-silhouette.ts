import {
  FullscreenPass,
  PostEffect,
  type EffectIO,
  type RenderGraph,
  type SceneOutput,
  type ShaderBit,
} from '@pixi/3d';

export const CITY_SELECTION_MASK_OUTPUT_NAME = 'citySelectedSilhouette';
export const CITY_SELECTION_DEPTH_BIAS = 0.04;

export const CITY_SELECTION_MASK_BIT: ShaderBit = {
  name: 'citySelectedSilhouetteWriter',
  outputs: { [CITY_SELECTION_MASK_OUTPUT_NAME]: 'vec4<f32>' },
  gpu: {
    fragment: {
      end: `outputs.${CITY_SELECTION_MASK_OUTPUT_NAME} = vec4<f32>(1.0);`,
    },
  },
  gl: {
    fragment: {
      end: `outputs.${CITY_SELECTION_MASK_OUTPUT_NAME} = vec4(1.0);`,
    },
  },
};

export const CITY_SELECTION_MASK_OUTPUT: SceneOutput = {
  name: CITY_SELECTION_MASK_OUTPUT_NAME,
  format: 'rgba16float',
  clearValue: [0, 0, 0, 0],
};

/** Composites a depth-aware, CSS-pixel silhouette around the selected static owner's visible surfaces. */
export class CityStaticSelectionSilhouettePass extends PostEffect {
  public override readonly requiredOutputs = [CITY_SELECTION_MASK_OUTPUT];

  public constructor(resolution: number) {
    super({ stage: 'afterToneMapping' });
    this.resolution = resolution;
  }

  private readonly resolution: number;

  public override build(graph: RenderGraph, io: EffectIO): void {
    const mask = graph.getSceneOutput(CITY_SELECTION_MASK_OUTPUT);
    const fragment = createSilhouetteFragment(this.resolution);
    graph.addPass(
      new FullscreenPass({
        renderer: io.renderer,
        reads: { color: io.input, color2: mask, depth: graph.sceneDepth },
        writes: io.output,
        fragment,
      }),
    );
  }
}

/** Returns whether a visible mask neighbor may extend into the current screen pixel. */
export function shouldDrawCitySelectionSilhouette(
  targetMask: boolean,
  neighborMask: boolean,
  targetDepth: number,
  neighborDepth: number,
): boolean {
  return (
    !targetMask &&
    neighborMask &&
    Number.isFinite(targetDepth) &&
    Number.isFinite(neighborDepth) &&
    targetDepth + CITY_SELECTION_DEPTH_BIAS >= neighborDepth
  );
}

function createSilhouetteFragment(resolution: number): { gpu: string; gl: string } {
  const radius = (2 * resolution).toFixed(2);
  const gpu = `
fn effect(uv: vec2<f32>) -> vec4<f32> {
  let color = sampleColor(uv);
  if (sampleColor2(uv).a > 0.1) {
    return color;
  }

  let offset = viewTexel() * ${radius};
  let targetDepth = linearDepth(sampleDepth(uv));
  var found = false;

  let uv0 = uv + vec2<f32>(-offset.x, -offset.y);
  let mask0 = sampleColor2(uv0).a;
  if (mask0 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv0))) { found = true; }
  let uv1 = uv + vec2<f32>(0.0, -offset.y);
  let mask1 = sampleColor2(uv1).a;
  if (mask1 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv1))) { found = true; }
  let uv2 = uv + vec2<f32>(offset.x, -offset.y);
  let mask2 = sampleColor2(uv2).a;
  if (mask2 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv2))) { found = true; }
  let uv3 = uv + vec2<f32>(-offset.x, 0.0);
  let mask3 = sampleColor2(uv3).a;
  if (mask3 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv3))) { found = true; }
  let uv4 = uv + vec2<f32>(offset.x, 0.0);
  let mask4 = sampleColor2(uv4).a;
  if (mask4 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv4))) { found = true; }
  let uv5 = uv + vec2<f32>(-offset.x, offset.y);
  let mask5 = sampleColor2(uv5).a;
  if (mask5 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv5))) { found = true; }
  let uv6 = uv + vec2<f32>(0.0, offset.y);
  let mask6 = sampleColor2(uv6).a;
  if (mask6 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv6))) { found = true; }
  let uv7 = uv + vec2<f32>(offset.x, offset.y);
  let mask7 = sampleColor2(uv7).a;
  if (mask7 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv7))) { found = true; }

  if (found) {
    return vec4<f32>(0.0, 0.86, 0.91, 1.0);
  }
  return color;
}
`;
  const gl = `
vec4 effect(vec2 uv) {
  vec4 color = sampleColor(uv);
  if (sampleColor2(uv).a > 0.1) {
    return color;
  }

  vec2 offset = viewTexel() * ${radius};
  float targetDepth = linearDepth(sampleDepth(uv));
  bool found = false;

  vec2 uv0 = uv + vec2(-offset.x, -offset.y);
  float mask0 = sampleColor2(uv0).a;
  if (mask0 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv0))) { found = true; }
  vec2 uv1 = uv + vec2(0.0, -offset.y);
  float mask1 = sampleColor2(uv1).a;
  if (mask1 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv1))) { found = true; }
  vec2 uv2 = uv + vec2(offset.x, -offset.y);
  float mask2 = sampleColor2(uv2).a;
  if (mask2 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv2))) { found = true; }
  vec2 uv3 = uv + vec2(-offset.x, 0.0);
  float mask3 = sampleColor2(uv3).a;
  if (mask3 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv3))) { found = true; }
  vec2 uv4 = uv + vec2(offset.x, 0.0);
  float mask4 = sampleColor2(uv4).a;
  if (mask4 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv4))) { found = true; }
  vec2 uv5 = uv + vec2(-offset.x, offset.y);
  float mask5 = sampleColor2(uv5).a;
  if (mask5 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv5))) { found = true; }
  vec2 uv6 = uv + vec2(0.0, offset.y);
  float mask6 = sampleColor2(uv6).a;
  if (mask6 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv6))) { found = true; }
  vec2 uv7 = uv + vec2(offset.x, offset.y);
  float mask7 = sampleColor2(uv7).a;
  if (mask7 > 0.1 && targetDepth + ${CITY_SELECTION_DEPTH_BIAS.toFixed(2)} >= linearDepth(sampleDepth(uv7))) { found = true; }

  if (found) {
    return vec4(0.0, 0.86, 0.91, 1.0);
  }
  return color;
}
`;

  return { gpu, gl };
}
