import { Primitive, type Document, type mat4, type Material, type Node } from "@gltf-transform/core";
import type { Box, StaticMesh, StaticMeshTriangle, StaticMeshVertex, UV } from "@l2ts/uobject";
import { GltfError } from "./error.ts";

export interface ImportedMaterial {
  name: string;
  texture?: { name: string; mimeType: string; data: Uint8Array };
  alphaMode?: "OPAQUE" | "MASK" | "BLEND";
  alphaCutoff?: number;
  doubleSided?: boolean;
  extras?: Record<string, unknown>;
}

export interface StaticMeshImport {
  mesh: StaticMesh;
  materials: ImportedMaterial[];
}

export interface StaticMeshOptions {
  scale?: number;
  template?: StaticMesh;
}

const maxVertices = 0x10000;
const white = 0xffffffff;

interface Corner {
  position: [number, number, number];
  normal: [number, number, number];
  uvs: UV[];
  color: number;
}

const transformPoint = (m: mat4, [x, y, z]: number[]): [number, number, number] => [
  m[0] * x! + m[4] * y! + m[8] * z! + m[12],
  m[1] * x! + m[5] * y! + m[9] * z! + m[13],
  m[2] * x! + m[6] * y! + m[10] * z! + m[14],
];

const normalMatrix = (m: mat4) => {
  const [a, b, c, d, e, f, g, h, i] = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const determinant = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);
  const inverse = [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d];
  return { matrix: inverse.map((value) => value / (determinant || 1)), determinant };
};

const transformNormal = (n: number[], [a, b, c, d, e, f, g, h, i]: number[], fallback: [number, number, number]): [number, number, number] => {
  const x = a! * n[0]! + b! * n[1]! + c! * n[2]!;
  const y = d! * n[0]! + e! * n[1]! + f! * n[2]!;
  const z = g! * n[0]! + h! * n[1]! + i! * n[2]!;
  const length = Math.hypot(x, y, z);
  return length > 0 ? [x / length, y / length, z / length] : fallback;
};

const triangles = (primitive: Primitive) => {
  const count = primitive.getAttribute("POSITION")!.getCount();
  const indices = primitive.getIndices();
  const index = (i: number) => (indices ? indices.getScalar(i) : i);
  const length = indices ? indices.getCount() : count;
  const out: [number, number, number][] = [];
  switch (primitive.getMode()) {
    case Primitive.Mode.TRIANGLES:
      for (let i = 0; i + 2 < length; i += 3) out.push([index(i), index(i + 1), index(i + 2)]);
      break;
    case Primitive.Mode.TRIANGLE_STRIP:
      for (let i = 0; i + 2 < length; i++) out.push(i & 1 ? [index(i + 1), index(i), index(i + 2)] : [index(i), index(i + 1), index(i + 2)]);
      break;
    case Primitive.Mode.TRIANGLE_FAN:
      for (let i = 1; i + 1 < length; i++) out.push([index(0), index(i), index(i + 1)]);
      break;
  }
  return out;
};

const packColor = (rgba: number[]) => {
  const byte = (value: number | undefined) => Math.max(0, Math.min(255, Math.round((value ?? 1) * 255)));
  return ((byte(rgba[3]) << 24) | (byte(rgba[0]) << 16) | (byte(rgba[1]) << 8) | byte(rgba[2])) >>> 0;
};

const faceNormal = (a: number[], b: number[], c: number[]): [number, number, number] => {
  const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
  const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
  const n: [number, number, number] = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  const length = Math.hypot(...n);
  return length > 0 ? [n[0] / length, n[1] / length, n[2] / length] : [0, 0, 1];
};

const toEngine = ([x, y, z]: number[], scale: number) => ({ x: Math.fround(z! * scale) + 0, y: Math.fround(-x! * scale) + 0, z: Math.fround(y! * scale) + 0 });

const bounds = (points: { x: number; y: number; z: number }[]): Box => {
  if (points.length === 0) return { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 }, valid: false };
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const p of points)
    for (const k of ["x", "y", "z"] as const) {
      min[k] = Math.min(min[k], p[k]);
      max[k] = Math.max(max[k], p[k]);
    }
  return { min, max, valid: true };
};

export function importStaticMesh(document: Document, options: StaticMeshOptions = {}): StaticMeshImport {
  const scale = options.scale ?? 52.5;
  const root = document.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  if (!scene) throw new GltfError("The file has no scene");

  const materialSlots = new Map<Material | null, number>();
  const corners: Corner[][] = [];
  const triangleMaterials: number[] = [];
  let channels = 1;

  scene.traverse((node: Node) => {
    const mesh = node.getMesh();
    if (!mesh) return;
    const world = node.getWorldMatrix();
    const { matrix: normals, determinant } = normalMatrix(world);
    for (const primitive of mesh.listPrimitives()) {
      const position = primitive.getAttribute("POSITION");
      if (!position) continue;
      const normal = primitive.getAttribute("NORMAL");
      const color = primitive.getAttribute("COLOR_0");
      const coordinates: NonNullable<ReturnType<Primitive["getAttribute"]>>[] = [];
      for (let set = 0; primitive.getAttribute(`TEXCOORD_${set}`); set++) coordinates.push(primitive.getAttribute(`TEXCOORD_${set}`)!);
      channels = Math.max(channels, coordinates.length);
      const material = primitive.getMaterial();
      if (!materialSlots.has(material)) materialSlots.set(material, materialSlots.size);
      const slot = materialSlots.get(material)!;
      const element = (accessor: NonNullable<typeof position>, i: number) => accessor.getElement(i, []);
      for (const triangle of triangles(primitive)) {
        const order = determinant < 0 ? [triangle[0], triangle[2], triangle[1]] : triangle;
        const points = order.map((i) => transformPoint(world, element(position, i)));
        const flat = faceNormal(points[0]!, points[1]!, points[2]!);
        corners.push(
          order.map((i, k) => ({
            position: points[k]!,
            normal: normal ? transformNormal(element(normal, i), normals, flat) : flat,
            uvs: coordinates.map((accessor) => {
              const [u, v] = element(accessor, i);
              return { u: Math.fround(u!), v: Math.fround(v!) };
            }),
            color: color ? packColor(element(color, i)) : white,
          })),
        );
        triangleMaterials.push(slot);
      }
    }
  });

  if (corners.length === 0) throw new GltfError("The scene has no triangles");

  const vertices: StaticMeshVertex[] = [];
  const colors: number[] = [];
  const streams: UV[][] = Array.from({ length: channels }, () => []);
  const lookup = new Map<string, number>();
  const vertexOf = (corner: Corner) => {
    const position = toEngine(corner.position, scale);
    const normal = toEngine(corner.normal, 1);
    const uvs = Array.from({ length: channels }, (_, k) => corner.uvs[k] ?? { u: 0, v: 0 });
    const key = [position.x, position.y, position.z, normal.x, normal.y, normal.z, corner.color, ...uvs.flatMap((uv) => [uv.u, uv.v])].join(",");
    let index = lookup.get(key);
    if (index === undefined) {
      index = vertices.length;
      if (index >= maxVertices) throw new GltfError(`The model needs more than ${maxVertices} vertices, which a static mesh can't hold`);
      lookup.set(key, index);
      vertices.push({ position, normal });
      colors.push(corner.color);
      uvs.forEach((uv, k) => streams[k]!.push(uv));
    }
    return index;
  };

  const sectionIndices: number[][] = Array.from({ length: materialSlots.size }, () => []);
  const raw: StaticMeshTriangle[] = [];
  corners.forEach((triangle, t) => {
    const indices = triangle.map(vertexOf);
    if (indices[0] === indices[1] || indices[1] === indices[2] || indices[0] === indices[2]) return;
    sectionIndices[triangleMaterials[t]!]!.push(...indices);
    raw.push({
      vertices: [vertices[indices[0]!]!.position, vertices[indices[1]!]!.position, vertices[indices[2]!]!.position],
      uvs: Array.from({ length: channels }, (_, k) => [triangle[0]!.uvs[k] ?? { u: 0, v: 0 }, triangle[1]!.uvs[k] ?? { u: 0, v: 0 }, triangle[2]!.uvs[k] ?? { u: 0, v: 0 }]),
      colors: [triangle[0]!.color, triangle[1]!.color, triangle[2]!.color],
      material: triangleMaterials[t]!,
      smoothingGroups: 1,
    });
  });

  const indices: number[] = [];
  const sections = sectionIndices.map((list) => {
    const section = { strip: 0, firstIndex: indices.length, minVertex: list.length ? Math.min(...list) : 0, maxVertex: list.length ? Math.max(...list) : 0, triangles: list.length / 3, primitives: list.length / 3 };
    indices.push(...list);
    return section;
  });

  const edges = new Set<string>();
  const wireframe: number[] = [];
  for (let t = 0; t < indices.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = indices[t + k]!, b = indices[t + ((k + 1) % 3)]!;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (edges.has(key)) continue;
      edges.add(key);
      wireframe.push(a, b);
    }

  const box = bounds(vertices.map((vertex) => vertex.position));
  const center = { x: Math.fround((box.min.x + box.max.x) / 2), y: Math.fround((box.min.y + box.max.y) / 2), z: Math.fround((box.min.z + box.max.z) / 2) };
  const radius = Math.fround(Math.hypot(box.max.x - center.x, box.max.y - center.y, box.max.z - center.z));
  const template = options.template;

  const mesh: StaticMesh = {
    bounds: box,
    sphere: { center, radius },
    sections,
    meshBounds: box,
    vertices,
    colors,
    alphas: colors.map(() => white),
    uvs: streams.map((coordinates, index) => ({ coordinates, index, revision: 1 })),
    indices,
    wireframe,
    revisions: { vertices: 1, colors: 1, alphas: 1, indices: 1, wireframe: 1 },
    collisionModel: 0,
    collision: { triangles: [], nodes: [] },
    triangles: raw,
    internalVersion: template?.internalVersion ?? 9,
    physics: template?.physics ?? 0,
    authenticationKey: template?.authenticationKey ?? 0,
  };
  if (template?.collision.scale) mesh.collision.scale = { x: 1, y: 1, z: 1 };
  if (template?.collision.lazy) mesh.collision.lazy = true;
  if (template?.simpleCollision) mesh.simpleCollision = [0, 0, 0];
  if (template?.extra) mesh.extra = template.extra;
  if (template?.trailer) mesh.trailer = { coordinates: [], extra: template.trailer.extra };

  const materials = [...materialSlots.keys()].map((material, index): ImportedMaterial => {
    const name = material?.getName() || `Material${index}`;
    const texture = material?.getBaseColorTexture();
    const image = texture?.getImage();
    const result: ImportedMaterial = { name };
    if (texture && image) result.texture = { name: texture.getName() || texture.getURI() || `${name}Texture`, mimeType: texture.getMimeType(), data: image };
    if (material?.getAlphaMode() !== undefined && material.getAlphaMode() !== "OPAQUE") result.alphaMode = material.getAlphaMode();
    if (material?.getAlphaMode() === "MASK") result.alphaCutoff = material.getAlphaCutoff();
    if (material?.getDoubleSided()) result.doubleSided = true;
    if (material && Object.keys(material.getExtras()).length) result.extras = structuredClone(material.getExtras());
    return result;
  });

  return { mesh, materials };
}
