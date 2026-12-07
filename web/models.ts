/**
 * Kenney's Factory Kit (CC0: assets/factory-kit/License.txt): low-poly GLB models that all share one colour-map
 * texture. Loaded once before the first frame; the 3D view clones them or instances their meshes.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export const MODEL_NAMES = [
  'box-large',
  'cog-a',
  'conveyor-bars-stripe',
  'conveyor-corner',
  'conveyor-sides',
  'crane',
  'crane-lift',
  'floor',
  'hopper-square',
  'machine',
  'machine-window',
  'pipe-glass-large-bend',
  'pipe-glass-large-long',
  'pipe-large-long',
  'piston-round',
  'piston-thin-round',
  'screen-small',
  'structure-corner-outer',
  'structure-wall',
  'structure-yellow-tall',
  'warning-orange',
] as const;
export type ModelName = (typeof MODEL_NAMES)[number];

const COLORMAP = new URL('./assets/factory-kit/Textures/colormap.png', import.meta.url).href;
const models = new Map<ModelName, THREE.Group>();

/** Loads every model the view uses, pointing their texture at the bundled colour map. */
export async function loadModels(): Promise<void> {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => (url.endsWith('colormap.png') ? COLORMAP : url));
  const loader = new GLTFLoader(manager);
  await Promise.all(
    MODEL_NAMES.map(async (name) => {
      const gltf = await loader.loadAsync(new URL(`./assets/factory-kit/${name}.glb`, import.meta.url).href);
      gltf.scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      models.set(name, gltf.scene);
    }),
  );
}

/** A fresh copy of a model (geometry and materials shared). */
export function model(name: ModelName): THREE.Group {
  const m = models.get(name);
  if (!m) throw new Error(`model ${name} not loaded`);
  return m.clone(true);
}

/** The single mesh a model is made of, for instancing. */
export function meshOf(name: ModelName): THREE.Mesh {
  let found: THREE.Mesh | undefined;
  models.get(name)?.traverse((o) => {
    if (!found && o instanceof THREE.Mesh) found = o;
  });
  if (!found) throw new Error(`model ${name} has no mesh`);
  return found;
}
