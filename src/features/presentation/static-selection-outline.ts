import { Container3D, Mesh3D } from '@pixi/3d';

/** Returns the real prefab meshes whose silhouettes form a selected static model's outline. */
export function getStaticSelectionMeshes(root: Container3D): readonly Mesh3D[] {
  const meshes: Mesh3D[] = [];
  const visit = (container: Container3D): void => {
    for (const child of container.children) {
      if (child instanceof Mesh3D) {
        meshes.push(child);
      }
      if (child instanceof Container3D) {
        visit(child);
      }
    }
  };

  visit(root);
  return meshes;
}
