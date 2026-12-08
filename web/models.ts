/**
 * Kenney's Factory Kit (CC0: assets/factory-kit/License.txt): low-poly GLB models that all share one colour-map
 * texture; and, for the alien ground round the factory, rocks and craters from Kenney's Space Kit (CC0:
 * assets/space-kit/License.txt), OBJ models coloured by material name. Loaded once before the first frame; the 3D
 * view clones them or instances their meshes.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';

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

export const SPACE_NAMES = ['rocks', 'rocksSmall', 'rocksTall', 'rocksOre', 'rocksSmallOre', 'rocksTallOre', 'crater', 'craterLarge', 'meteorHalf', 'alienBones'] as const;
export type SpaceName = (typeof SPACE_NAMES)[number];

/** Space Kit models are 10 units to a tile; they are loaded at one unit to a tile, like the Factory Kit's. */
const SPACE_SCALE = 0.1;
/** The Space Kit's materials, by name, recoloured for the factory's planet. */
const SPACE_MATERIALS: Record<string, THREE.Material> = {
  rock: new THREE.MeshStandardMaterial({ color: '#7a4a38', roughness: 0.95 }),
  alienPlant: new THREE.MeshStandardMaterial({ color: '#62d1b2', emissive: '#3fe0bb', emissiveIntensity: 0.9, roughness: 0.4 }),
  alienBone: new THREE.MeshStandardMaterial({ color: '#d9cdb8', roughness: 0.8 }),
  _defaultMat: new THREE.MeshStandardMaterial({ color: '#6e4636', roughness: 0.95 }),
};
const spaceModels = new Map<SpaceName, THREE.Group>();

const COLORMAP = new URL('./assets/factory-kit/Textures/colormap.png', import.meta.url).href;
const models = new Map<ModelName, THREE.Group>();

/** Loads every model the view uses, pointing their texture at the bundled colour map. */
export async function loadModels(): Promise<void> {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => (url.endsWith('colormap.png') ? COLORMAP : url));
  const loader = new GLTFLoader(manager);
  await Promise.all([
    ...MODEL_NAMES.map(async (name) => {
      const gltf = await loader.loadAsync(new URL(`./assets/factory-kit/${name}.glb`, import.meta.url).href);
      gltf.scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      models.set(name, gltf.scene);
    }),
    ...SPACE_NAMES.map(async (name) => {
      const group = await new OBJLoader().loadAsync(new URL(`./assets/space-kit/Models/${name}.obj`, import.meta.url).href);
      // Centred on its footprint, standing on y = 0.
      const box = new THREE.Box3().setFromObject(group);
      const centre = box.getCenter(new THREE.Vector3());
      group.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.geometry.translate(-centre.x, -box.min.y, -centre.z);
        o.geometry.scale(SPACE_SCALE, SPACE_SCALE, SPACE_SCALE);
        const named = (m: THREE.Material) => SPACE_MATERIALS[m.name] ?? SPACE_MATERIALS._defaultMat;
        o.material = Array.isArray(o.material) ? o.material.map(named) : named(o.material);
        o.castShadow = true;
        o.receiveShadow = true;
      });
      spaceModels.set(name, group);
    }),
  ]);
}

/** A fresh copy of a Space Kit model, about one unit across (geometry and materials shared). */
export function spaceModel(name: SpaceName): THREE.Group {
  const m = spaceModels.get(name);
  if (!m) throw new Error(`model ${name} not loaded`);
  return m.clone(true);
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
