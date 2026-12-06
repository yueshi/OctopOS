/* MiniApp host 3D runtime: renders declarative scene.json with Three.js. */
(function () {
  var THREE = window.THREE;
  if (!THREE) return;

  var active = new Map();

  function number(value, fallback) {
    return typeof value === "number" && isFinite(value) ? value : fallback;
  }

  function vec(value, fallback) {
    return Array.isArray(value) && value.length === 3
      ? [number(value[0], fallback[0]), number(value[1], fallback[1]), number(value[2], fallback[2])]
      : fallback.slice();
  }

  function applyTransform(object, transform) {
    if (!transform) return;
    var position = vec(transform.position, [0, 0, 0]);
    var rotation = vec(transform.rotation, [0, 0, 0]);
    var scale = vec(transform.scale, [1, 1, 1]);
    object.position.set(position[0], position[1], position[2]);
    object.rotation.set(
      THREE.MathUtils.degToRad(rotation[0]),
      THREE.MathUtils.degToRad(rotation[1]),
      THREE.MathUtils.degToRad(rotation[2])
    );
    object.scale.set(scale[0], scale[1], scale[2]);
  }

  function material(definition) {
    var def = definition || {};
    if (typeof def === "string") def = { color: def };
    var options = {
      color: def.color || "#cbd5e1",
      metalness: number(def.metalness, 0.05),
      roughness: number(def.roughness, 0.85),
      transparent: number(def.opacity, 1) < 1,
      opacity: number(def.opacity, 1)
    };
    return new THREE.MeshStandardMaterial(options);
  }

  function geometry(node) {
    var geom = node.geometry || {};
    var kind = geom.kind || "box";
    var size = vec(geom.size, [100, 100, 100]);
    if (kind === "plane") return new THREE.PlaneGeometry(size[0], size[1]);
    if (kind === "sphere") return new THREE.SphereGeometry(size[0] / 2, 32, 16);
    if (kind === "cylinder") return new THREE.CylinderGeometry(size[0] / 2, size[0] / 2, size[1], 32);
    return new THREE.BoxGeometry(size[0], size[1], size[2]);
  }

  function embeddedAsset(assetId) {
    var encoded = window.__OCTOP_SCENE_ASSETS__ && window.__OCTOP_SCENE_ASSETS__[assetId];
    if (typeof encoded !== "string" || !encoded) return null;
    try {
      var binary = atob(encoded);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes.buffer;
    } catch (e) {
      return null;
    }
  }

  function parseModel(buffer) {
    return new Promise(function (resolve, reject) {
      if (!THREE.GLTFLoader) {
        reject(new Error("GLB loader is unavailable"));
        return;
      }
      var loader = new THREE.GLTFLoader();
      loader.parse(buffer, "", function (gltf) {
        resolve(gltf.scene);
      }, reject);
    });
  }

  function loadModel(node) {
    var embedded = embeddedAsset(node.asset);
    if (embedded) return parseModel(embedded);
    if (!window.octopApp || !window.octopApp.artifacts) {
      return Promise.reject(new Error("GLB loader is unavailable"));
    }
    return window.octopApp.artifacts.load(node.asset).then(parseModel);
  }

  async function mount(canvas, scene, options) {
    if (!canvas) throw new Error("engine.mount requires a canvas");
    if (!scene || !Array.isArray(scene.nodes)) throw new Error("engine.mount requires a scene");
    if (active.has(canvas)) dispose(canvas);
    var settings = options || {};
    var width = canvas.clientWidth || canvas.width || 640;
    var height = canvas.clientHeight || canvas.height || 360;
    var renderer = new THREE.WebGLRenderer({
      canvas: canvas,
      antialias: settings.quality !== "low",
      alpha: true,
      powerPreference: "high-performance"
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, settings.quality === "low" ? 1 : 2));
    renderer.setSize(width, height, false);
    if (THREE.SRGBColorSpace) renderer.outputColorSpace = THREE.SRGBColorSpace;

    var world = new THREE.Scene();
    world.background = new THREE.Color(settings.background || "#f6f8fb");
    var cameraDef = scene.camera || {};
    var target = vec(cameraDef.target, [0, 0, 0]);
    var distance = number(cameraDef.distance, 8000);
    var camera = new THREE.PerspectiveCamera(45, width / height, Math.max(1, distance / 1000), distance * 20);
    camera.position.set(target[0] + distance * 0.8, target[1] + distance * 0.6, target[2] + distance);
    camera.lookAt(target[0], target[1], target[2]);

    var controls = THREE.OrbitControls ? new THREE.OrbitControls(camera, canvas) : null;
    if (controls) {
      controls.target.set(target[0], target[1], target[2]);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.update();
    }

    var lights = Array.isArray(scene.lights) ? scene.lights : [];
    if (!lights.length) lights = [{ type: "ambient", intensity: 0.8 }];
    lights.forEach(function (light) {
      var color = light.color || "#ffffff";
      var intensity = number(light.intensity, 1);
      if (light.type === "directional") {
        var directional = new THREE.DirectionalLight(color, intensity);
        var position = vec(light.position, [3, 5, 4]);
        directional.position.set(position[0], position[1], position[2]);
        world.add(directional);
      } else if (light.type === "hemisphere") {
        world.add(new THREE.HemisphereLight(color, "#334155", intensity));
      } else {
        world.add(new THREE.AmbientLight(color, intensity));
      }
    });

    var nodeMap = new Map();
    for (var i = 0; i < scene.nodes.length; i++) {
      var node = scene.nodes[i];
      var object;
      if (node.type === "model") {
        object = await loadModel(node);
      } else {
        object = new THREE.Mesh(geometry(node), material(node.material));
      }
      object.userData.octopNode = node.id;
      applyTransform(object, node.transform);
      nodeMap.set(node.id, object);
      world.add(object);
    }

    var interactions = Array.isArray(scene.interactions) ? scene.interactions : [];
    var bindings = Array.isArray(scene.bindings) ? scene.bindings : [];
    var raycaster = new THREE.Raycaster();
    var pointer = new THREE.Vector2();
    function nodeIdAt(event) {
      var rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return "";
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      var hits = raycaster.intersectObjects(Array.from(nodeMap.values()), true);
      for (var h = 0; h < hits.length; h++) {
        var current = hits[h].object;
        while (current) {
          if (current.userData && current.userData.octopNode) return current.userData.octopNode;
          current = current.parent;
        }
      }
      return "";
    }
    function onPointer(event) {
      var id = nodeIdAt(event);
      if (!id) return;
      var binding = bindings.find(function (item) { return item.node === id; }) || null;
      var interaction = interactions.find(function (item) {
        return item.node === id && item.on === "click";
      }) || null;
      try {
        window.dispatchEvent(new CustomEvent("octop:scene-select", {
          detail: { node: id, binding: binding, interaction: interaction }
        }));
      } catch (e) {}
    }
    canvas.addEventListener("pointerdown", onPointer);

    var resizeObserver = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(function () {
        var nextWidth = canvas.clientWidth || width;
        var nextHeight = canvas.clientHeight || height;
        camera.aspect = nextWidth / nextHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(nextWidth, nextHeight, false);
      });
      resizeObserver.observe(canvas);
    }

    var frame = 0;
    var running = true;
    function animate() {
      if (!running) return;
      if (controls) controls.update();
      renderer.render(world, camera);
      frame = requestAnimationFrame(animate);
    }
    animate();

    function onContextLost(event) {
      if (event && typeof event.preventDefault === "function") event.preventDefault();
      running = false;
      try {
        window.dispatchEvent(new CustomEvent("octop:engine-context-lost", {
          detail: { reason: "webglcontextlost" }
        }));
      } catch (e) {}
    }
    canvas.addEventListener("webglcontextlost", onContextLost);

    var entry = {
      dispose: function () {
        running = false;
        cancelAnimationFrame(frame);
        canvas.removeEventListener("pointerdown", onPointer);
        canvas.removeEventListener("webglcontextlost", onContextLost);
        if (resizeObserver) resizeObserver.disconnect();
        if (controls) controls.dispose();
        world.traverse(function (object) {
          if (object.geometry) object.geometry.dispose();
          if (object.material) {
            if (Array.isArray(object.material)) object.material.forEach(function (item) { item.dispose(); });
            else object.material.dispose();
          }
        });
        renderer.dispose();
        active.delete(canvas);
      },
      renderer: renderer,
      scene: world,
      camera: camera
    };
    active.set(canvas, entry);
    return entry;
  }

  function dispose(canvas) {
    var entry = active.get(canvas);
    if (entry) entry.dispose();
  }

  window.__OCTOP_ENGINE__ = {
    mount: mount,
    dispose: dispose,
    version: 1
  };
})();
