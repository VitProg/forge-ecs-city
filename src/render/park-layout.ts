export interface ParkAnchor {
  readonly x: number;
  readonly z: number;
  readonly size: number;
}

export interface ParkBenchAnchor {
  readonly x: number;
  readonly z: number;
  readonly rotationY: number;
}

export interface ParkPathLayout {
  readonly centerX: number;
  readonly centerZ: number;
  readonly width: number;
  readonly depth: number;
}

export interface ParkLayout {
  readonly lawnInset: number;
  readonly paths: readonly ParkPathLayout[];
  readonly trees: readonly ParkAnchor[];
  readonly benches: readonly ParkBenchAnchor[];
}

/** Returns a compact, reusable park layout for square or 1-by-2 blocks. */
export function createParkLayout(width: number, depth: number): ParkLayout {
  const safeWidth = Math.max(2, width);
  const safeDepth = Math.max(2, depth);
  const longAlongX = safeWidth >= safeDepth;
  const longExtent = longAlongX ? safeWidth : safeDepth;
  const shortExtent = longAlongX ? safeDepth : safeWidth;
  const longHalf = longExtent / 2;
  const shortHalf = shortExtent / 2;
  const pathWidth = 0.42;
  const pathInset = Math.min(0.7, shortHalf * 0.28);
  const treeShortOffset = Math.max(0.6, shortHalf - 0.9);
  const longAxisRotation = longAlongX ? 0 : Math.PI / 2;
  const smallSquarePark = Math.abs(safeWidth - safeDepth) < 0.01 && safeWidth <= 5;
  const largeSquarePark = Math.abs(safeWidth - safeDepth) < 0.01 && safeWidth >= 8;
  const paths: ParkPathLayout[] = smallSquarePark
    ? [
        { centerX: 0, centerZ: 0, width: safeWidth - 2 * pathInset, depth: pathWidth },
        { centerX: -0.7, centerZ: -0.31, width: 0.34, depth: 0.62 },
        { centerX: 0.7, centerZ: -0.31, width: 0.34, depth: 0.62 },
      ]
    : longAlongX
      ? [
          { centerX: 0, centerZ: 0, width: safeWidth - 2 * pathInset, depth: pathWidth },
          { centerX: 0, centerZ: 0, width: pathWidth, depth: safeDepth - 2 * pathInset },
        ]
      : [
          { centerX: 0, centerZ: 0, width: pathWidth, depth: safeDepth - 2 * pathInset },
          { centerX: 0, centerZ: 0, width: safeWidth - 2 * pathInset, depth: pathWidth },
        ];
  const longTreePositions = smallSquarePark
    ? [-1.22, -0.4, 0.4, 1.22]
    : [-0.78, -0.26, 0.26, 0.78].map((fraction) => fraction * longHalf);
  const treeSizes = [0.66, 0.73, 0.69, 0.77, 0.71, 0.64, 0.75, 0.68] as const;
  const trees: ParkAnchor[] = largeSquarePark
    ? [
        ...[-0.68, -0.22, 0.22, 0.68].flatMap((fraction, index) => {
          const x = fraction * longHalf;
          const z = shortHalf - 2;
          const size = treeSizes[index % treeSizes.length] ?? 0.7;
          return [
            { x, z, size },
            { x, z: -z, size: size * 0.96 },
          ];
        }),
        ...[-1, 1].flatMap((side, index) => {
          const x = side * (longHalf - 2);
          const size = treeSizes[(index + 4) % treeSizes.length] ?? 0.7;
          return [
            { x, z: -1.8, size },
            { x, z: 1.8, size: size * 0.96 },
          ];
        }),
      ]
    : longAlongX
      ? longTreePositions.flatMap((position, index) => {
          const size = treeSizes[index % treeSizes.length] ?? 0.7;
          return [
            { x: position, z: treeShortOffset, size },
            ...(smallSquarePark ? [] : [{ x: position, z: -treeShortOffset, size: size * 0.96 }]),
          ];
        })
      : longTreePositions.flatMap((position, index) => {
          const size = treeSizes[index % treeSizes.length] ?? 0.7;
          return [
            { x: treeShortOffset, z: position, size },
            { x: -treeShortOffset, z: position, size: size * 0.96 },
          ];
        });
  const benchLongOffset = smallSquarePark ? 0.7 : Math.max(0.9, longHalf - 2.8);
  const benchShortOffset = smallSquarePark ? -0.82 : -0.68;
  const benches: ParkBenchAnchor[] = longAlongX
    ? [
        { x: -benchLongOffset, z: benchShortOffset, rotationY: longAxisRotation },
        { x: benchLongOffset, z: benchShortOffset, rotationY: longAxisRotation },
      ]
    : [
        { x: benchShortOffset, z: -benchLongOffset, rotationY: longAxisRotation },
        { x: benchShortOffset, z: benchLongOffset, rotationY: longAxisRotation },
      ];

  return {
    lawnInset: Math.min(0.62, Math.min(safeWidth, safeDepth) * 0.16),
    paths,
    trees,
    benches,
  };
}
