import { WebIO, type Document, type JSONDocument } from "@gltf-transform/core";

export { GltfError } from "./error.ts";
export { exportStaticMesh, type StaticMeshExportOptions } from "./export.ts";
export { exportSkeletalMesh, type SkeletalMeshExportOptions } from "./skeletal.ts";
export { importStaticMesh, type ImportedMaterial, type StaticMeshImport, type StaticMeshOptions } from "./import.ts";

const glbMagic = 0x46546c67;

export async function readGltf(data: Uint8Array, resources: Record<string, Uint8Array> = {}): Promise<Document> {
  const io = new WebIO();
  if (data.length >= 4 && new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true) === glbMagic) return io.readBinary(new Uint8Array(data));
  const copies = Object.fromEntries(Object.entries(resources).map(([uri, bytes]) => [uri, new Uint8Array(bytes)]));
  return io.readJSON({ json: JSON.parse(new TextDecoder().decode(data)), resources: copies });
}

export function writeGltf(document: Document, format?: "glb"): Promise<Uint8Array>;
export function writeGltf(document: Document, format: "gltf"): Promise<JSONDocument>;
export function writeGltf(document: Document, format: "glb" | "gltf"): Promise<Uint8Array | JSONDocument>;
export function writeGltf(document: Document, format: "glb" | "gltf" = "glb"): Promise<Uint8Array | JSONDocument> {
  const io = new WebIO();
  return format === "gltf" ? io.writeJSON(document) : io.writeBinary(document);
}
