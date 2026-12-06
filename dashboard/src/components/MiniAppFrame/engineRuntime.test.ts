import { describe, expect, it } from "vitest";

import engineRuntimeSource from "../../../../src/octop/infra/apps/engine_runtime.js?raw";

/**
 * A deliberately tiny THREE stub. The runtime only needs the object graph and
 * the renderer methods used by ``mount``/``dispose``; the test is about the
 * WebGL context-loss contract, not rendering output.
 */
class Vector3 {
  set(_x: number, _y: number, _z: number) {
    return this;
  }
}

class Object3D {
  position = new Vector3();
  rotation = new Vector3();
  scale = new Vector3();
  userData: Record<string, unknown> = {};
  children: Object3D[] = [];

  add(child: Object3D) {
    this.children.push(child);
  }

  traverse(callback: (node: Object3D) => void) {
    callback(this);
    for (const child of this.children) child.traverse(callback);
  }
}

class Scene extends Object3D {
  background: unknown = null;
}

class Mesh extends Object3D {
  geometry = { dispose: () => {} };
  material = { dispose: () => {} };
}

class PerspectiveCamera extends Object3D {
  aspect = 1;
  updateProjectionMatrix() {}
  lookAt() {}
}

class WebGLRenderer {
  outputColorSpace: unknown;
  constructor(_options: unknown) {}
  setPixelRatio() {}
  setSize() {}
  render() {}
  dispose() {}
}

class Color {
  constructor(_value?: unknown) {}
}

class AmbientLight extends Object3D {
  constructor(_color?: unknown, _intensity?: unknown) {
    super();
  }
}

class DirectionalLight extends Object3D {
  constructor(_color?: unknown, _intensity?: unknown) {
    super();
  }
}

class HemisphereLight extends Object3D {
  constructor(_color?: unknown, _intensity?: unknown) {
    super();
  }
}

class BoxGeometry {
  constructor(..._args: unknown[]) {}
  dispose() {}
}

class MeshStandardMaterial {
  constructor(_options?: unknown) {}
  dispose() {}
}

class Raycaster {
  setFromCamera() {}
  intersectObjects() {
    return [];
  }
}

class Vector2 {
  x = 0;
  y = 0;
}

const THREE = {
  WebGLRenderer,
  Scene,
  Color,
  PerspectiveCamera,
  AmbientLight,
  DirectionalLight,
  HemisphereLight,
  Mesh,
  BoxGeometry,
  MeshStandardMaterial,
  Raycaster,
  Vector2,
  MathUtils: { degToRad: (value: number) => (value * Math.PI) / 180 },
  SRGBColorSpace: "srgb",
};

type Engine = {
  mount: (
    canvas: HTMLCanvasElement,
    scene: unknown,
    options?: unknown,
  ) => Promise<{ dispose: () => void }>;
  dispose: (canvas: HTMLCanvasElement) => void;
};

type TestWindow = Window & {
  THREE?: unknown;
  __OCTOP_ENGINE__?: Engine;
  requestAnimationFrame: (callback: FrameRequestCallback) => number;
  cancelAnimationFrame: (handle: number) => void;
};

describe("engine runtime context loss", () => {
  it("dispatches octop:engine-context-lost and prevents the default", async () => {
    const w = window as TestWindow;
    const originalRaf = w.requestAnimationFrame;
    const originalCaf = w.cancelAnimationFrame;
    const originalThree = w.THREE;
    w.THREE = THREE;
    w.requestAnimationFrame = () => 0;
    w.cancelAnimationFrame = () => {};

    try {
      new Function(engineRuntimeSource)();
      const engine = w.__OCTOP_ENGINE__;
      expect(engine).toBeDefined();
      if (!engine) return;

      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 200;
      const mounted = await engine.mount(
        canvas,
        {
          nodes: [
            {
              id: "box",
              type: "mesh",
              geometry: { kind: "box", size: [100, 100, 100] },
              material: { color: "#ffffff" },
              transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
            },
          ],
        },
        {},
      );
      expect(mounted).toBeDefined();

      const events: unknown[] = [];
      const listener = (event: Event) => {
        events.push((event as CustomEvent).detail);
      };
      w.addEventListener("octop:engine-context-lost", listener);
      try {
        const lost = new Event("webglcontextlost", { cancelable: true });
        canvas.dispatchEvent(lost);
        expect(lost.defaultPrevented).toBe(true);
        expect(events).toEqual([{ reason: "webglcontextlost" }]);
      } finally {
        w.removeEventListener("octop:engine-context-lost", listener);
      }
      engine.dispose(canvas);
    } finally {
      delete w.__OCTOP_ENGINE__;
      w.THREE = originalThree;
      w.requestAnimationFrame = originalRaf;
      w.cancelAnimationFrame = originalCaf;
    }
  });
});
