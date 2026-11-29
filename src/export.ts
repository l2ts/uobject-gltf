import { Document, type Accessor } from "@gltf-transform/core";
import type { StaticMesh } from "@l2ts/uobject";
import type { ImportedMaterial } from "./import.ts";
import { GltfError } from "./error.ts";

export interface StaticMeshExportOptions {
  name?: string;
  scale?: number;
  materials?: ImportedMaterial[];
}

export function exportStaticMesh(mesh: StaticMesh, options: StaticMeshExportOptions = {}): Document {
  return exportGeometry(mesh, options);
}

type Geometry = Pick<StaticMesh, "vertices" | "uvs" | "colors" | "sections" | "indices">;
type Normal = Geometry["vertices"][number]["normal"];

export function exportGeometry(mesh: Geometry, options: StaticMeshExportOptions = {}, sectionNormals?: ReadonlyMap<number, ReadonlyMap<number, Normal>>): Document {
  const scale = options.scale ?? 52.5;
  if (!Number.isFinite(scale) || scale <= 0) throw new GltfError("Scale must be a positive finite number");
  if (!mesh.vertices.length) throw new GltfError("The mesh has no vertices");
  const document = new Document();
  const buffer = document.createBuffer().setURI("mesh.bin");
  const accessor = (type: "VEC2" | "VEC3" | "VEC4" | "SCALAR", array: Float32Array | Uint8Array | Uint16Array | Uint32Array) => {
    if (!array.every(Number.isFinite)) throw new GltfError("The mesh contains non-finite vertex data");
    return document.createAccessor().setType(type).setBuffer(buffer).setArray(array);
  };
  const position = accessor("VEC3", new Float32Array(mesh.vertices.flatMap(({ position: p }) => [-p.y / scale, p.z / scale, p.x / scale])));
  const normals = (overrides?: ReadonlyMap<number, Normal>) => accessor("VEC3", new Float32Array(mesh.vertices.flatMap(({ normal }, i) => {
    const n = overrides?.get(i) ?? normal;
    if (![n.x, n.y, n.z].every(Number.isFinite)) throw new GltfError("The mesh contains non-finite normals");
    const length = Math.hypot(n.x, n.y, n.z);
    return length ? [-n.y / length, n.z / length, n.x / length] : [0, 1, 0];
  })));
  const attributes: [string, Accessor][] = [["POSITION", position], ["NORMAL", normals()]];
  mesh.uvs.forEach((stream, index) => {
    if (stream.coordinates.length !== mesh.vertices.length) throw new GltfError(`UV stream ${index} does not match the vertex count`);
    attributes.push([`TEXCOORD_${index}`, accessor("VEC2", new Float32Array(stream.coordinates.flatMap(({ u, v }) => [u, v])))]);
  });
  if (mesh.colors.length) {
    if (mesh.colors.length !== mesh.vertices.length) throw new GltfError("The color stream does not match the vertex count");
    attributes.push(["COLOR_0", accessor("VEC4", new Uint8Array(mesh.colors.flatMap((color) => [(color >>> 16) & 255, (color >>> 8) & 255, color & 255, color >>> 24]))).setNormalized(true)]);
  }
  const output = document.createMesh(options.name ?? "StaticMesh");
  mesh.sections.forEach((section, slot) => {
    if (!Number.isInteger(section.firstIndex) || section.firstIndex < 0 || !Number.isInteger(section.primitives) || section.primitives < 0) throw new GltfError(`Invalid index range in section ${slot}`);
    const count = section.primitives;
    const end = section.firstIndex + (section.strip ? (count ? count + 2 : 0) : count * 3);
    if (end > mesh.indices.length) throw new GltfError(`Section ${slot} exceeds the index buffer`);
    const indices: number[] = [];
    for (let i = 0; i < count; i++) {
      const at = section.firstIndex + (section.strip ? i : i * 3);
      const triangle = [mesh.indices[at], mesh.indices[at + 1], mesh.indices[at + 2]];
      if (triangle.some((index) => !Number.isInteger(index) || index < 0 || index >= mesh.vertices.length)) throw new GltfError(`Section ${slot} has an invalid vertex index`);
      if (triangle[0] === triangle[1] || triangle[1] === triangle[2] || triangle[0] === triangle[2]) continue;
      if (section.strip && (i & 1)) [triangle[0], triangle[1]] = [triangle[1], triangle[0]];
      indices.push(...triangle);
    }
    if (!indices.length) return;
    const source = options.materials?.[slot];
    const material = document.createMaterial(source?.name ?? `Material${slot}`).setMetallicFactor(0).setRoughnessFactor(1);
    if (source?.alphaMode) material.setAlphaMode(source.alphaMode);
    if (source?.alphaCutoff !== undefined) {
      if (!Number.isFinite(source.alphaCutoff) || source.alphaCutoff < 0 || source.alphaCutoff > 1) throw new GltfError("Alpha cutoff must be between zero and one");
      material.setAlphaCutoff(source.alphaCutoff);
    }
    if (source?.doubleSided !== undefined) material.setDoubleSided(source.doubleSided);
    if (source?.extras) material.setExtras(structuredClone(source.extras));
    if (source?.texture) {
      const { name, mimeType, data } = source.texture;
      if (mimeType !== "image/png" && mimeType !== "image/jpeg") throw new GltfError(`Unsupported base color image type ${mimeType}`);
      if (!mesh.uvs.length) throw new GltfError(`Textured section ${slot} has no UV coordinates`);
      material.setBaseColorTexture(document.createTexture(name).setMimeType(mimeType).setImage(new Uint8Array(data)));
    }
    if (!source?.alphaMode && mesh.colors.some((color) => (color >>> 24) < 255)) material.setAlphaMode("BLEND");
    const primitive = document.createPrimitive().setMaterial(material).setIndices(accessor("SCALAR", mesh.vertices.length > 65535 ? new Uint32Array(indices) : new Uint16Array(indices)));
    for (const [semantic, attribute] of attributes) primitive.setAttribute(semantic, attribute);
    const overrides = sectionNormals?.get(slot);
    if (overrides?.size) primitive.setAttribute("NORMAL", normals(overrides));
    output.addPrimitive(primitive);
  });
  if (!output.listPrimitives().length) throw new GltfError("The mesh has no triangles");
  document.getRoot().setDefaultScene(document.createScene(options.name ?? "StaticMesh").addChild(document.createNode(options.name ?? "StaticMesh").setMesh(output)));
  return document;
}
