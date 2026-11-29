import assert from "node:assert/strict";
import { test } from "node:test";
import { Document } from "@gltf-transform/core";
import type { StaticMesh } from "@l2ts/uobject";
import { exportStaticMesh, GltfError, importStaticMesh, readGltf, writeGltf } from "../src/index.ts";

const fixture = () => {
  const document = new Document();
  const buffer = document.createBuffer();
  const attribute = (type: "VEC2" | "VEC3" | "VEC4" | "SCALAR", values: number[], indices = false) => document.createAccessor().setType(type).setBuffer(buffer).setArray(indices ? new Uint16Array(values) : new Float32Array(values));
  const position = attribute("VEC3", [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
  const normal = attribute("VEC3", [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const uv0 = attribute("VEC2", [0, 1, 1, 1, 1, 0, 0, 0]);
  const uv1 = attribute("VEC2", [0.25, 0.5, 0.5, 0.5, 0.5, 0.25, 0.25, 0.25]);
  const color = attribute("VEC4", [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 0.5, 1, 1, 1, 1]);
  const mesh = document.createMesh("Quad");
  [[0, 1, 2], [0, 2, 3]].forEach((indices, index) => {
    mesh.addPrimitive(document.createPrimitive().setIndices(attribute("SCALAR", indices, true)).setAttribute("POSITION", position).setAttribute("NORMAL", normal).setAttribute("TEXCOORD_0", uv0).setAttribute("TEXCOORD_1", uv1).setAttribute("COLOR_0", color).setMaterial(document.createMaterial(`Paint${index}`)));
  });
  document.createScene().addChild(document.createNode().setMesh(mesh));
  return importStaticMesh(document);
};

const corners = (mesh: StaticMesh) => mesh.sections.map((section) => mesh.indices.slice(section.firstIndex, section.firstIndex + section.primitives * 3).map((index) => ({
  ...mesh.vertices[index],
  color: mesh.colors[index],
  uvs: mesh.uvs.map((stream) => stream.coordinates[index]),
})));

test("exports axes, units, winding, colors, UVs and section materials", () => {
  const { mesh, materials } = fixture();
  const before = structuredClone(mesh);
  const document = exportStaticMesh(mesh, { name: "Quad", materials });
  const root = document.getRoot();
  assert.equal(root.getDefaultScene()!.listChildren()[0].getName(), "Quad");
  const primitives = root.listMeshes()[0].listPrimitives();
  assert.equal(primitives.length, 2);
  assert.deepEqual(primitives.map((p) => p.getMaterial()!.getName()), ["Paint0", "Paint1"]);
  assert.deepEqual(primitives[0].getAttribute("POSITION")!.getElement(1, []), [1, 0, 0]);
  assert.deepEqual(primitives[0].getAttribute("NORMAL")!.getElement(1, []).map((v) => v || 0), [0, 0, 1]);
  assert.deepEqual([...primitives[0].getIndices()!.getArray()!], [0, 1, 2]);
  assert.deepEqual(primitives[0].getAttribute("COLOR_0")!.getElement(0, []), [1, 0, 0, 1]);
  assert.equal(primitives[0].getMaterial()!.getAlphaMode(), "BLEND");
  assert.equal(primitives[0].getMaterial()!.getMetallicFactor(), 0);
  assert.deepEqual(corners(importStaticMesh(document).mesh), corners(mesh));
  assert.deepEqual(mesh, before);
});

test("writes GLB and glTF resources with embedded base color images", async () => {
  const { mesh, materials } = fixture();
  const data = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==", "base64"));
  materials[0].texture = { name: "Paint", mimeType: "image/png", data };
  for (const format of ["glb", "gltf"] as const) {
    const document = exportStaticMesh(mesh, { materials });
    const result = await writeGltf(document, format);
    const reread = result instanceof Uint8Array ? await readGltf(result) : await readGltf(new TextEncoder().encode(JSON.stringify(result.json)), result.resources);
    const imported = importStaticMesh(reread);
    assert.deepEqual(corners(imported.mesh), corners(mesh));
    assert.deepEqual(imported.materials.map((m) => m.name), materials.map((m) => m.name));
    assert.equal(imported.materials[0].texture!.mimeType, "image/png");
    assert.deepEqual(imported.materials[0].texture!.data, data);
    if (!(result instanceof Uint8Array)) assert.ok(result.resources["mesh.bin"]);
  }
  const binary = await writeGltf(exportStaticMesh(mesh));
  assert.equal(new DataView(binary.buffer, binary.byteOffset).getUint32(0, true), 0x46546c67);
});

test("reverses custom import scales", () => {
  const { mesh } = fixture();
  const document = exportStaticMesh(mesh, { scale: 10 });
  assert.equal(document.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute("POSITION")!.getElement(1, [])[0], 5.25);
  assert.deepEqual(corners(importStaticMesh(document, { scale: 10 }).mesh), corners(mesh));
});

test("preserves explicit material settings and structured metadata through GLB", async () => {
  const { mesh, materials } = fixture();
  const extras = { materialGraph: { root: 0, nodes: [{ type: "Shader", inputs: { Opacity: 1 } }, { type: "Texture" }] } };
  Object.assign(materials[0], { alphaMode: "MASK", alphaCutoff: 0.25, doubleSided: true, extras });
  const document = await readGltf(await writeGltf(exportStaticMesh(mesh, { materials })));
  const material = document.getRoot().listMaterials()[0];
  assert.equal(material.getAlphaMode(), "MASK");
  assert.equal(material.getAlphaCutoff(), 0.25);
  assert.equal(material.getDoubleSided(), true);
  assert.deepEqual(material.getExtras(), materials[0].extras);
  const imported = importStaticMesh(document).materials[0];
  assert.equal(imported.alphaMode, "MASK");
  assert.equal(imported.alphaCutoff, 0.25);
  assert.equal(imported.doubleSided, true);
  assert.deepEqual(imported.extras, extras);
});

test("exports triangle strips using primitive counts and skips degenerate connectors", () => {
  const { mesh } = fixture();
  mesh.sections = [{ strip: 1, firstIndex: 0, minVertex: 0, maxVertex: 3, triangles: 99, primitives: 4 }];
  mesh.indices = [0, 1, 3, 2, 2, 0];
  const primitive = exportStaticMesh(mesh).getRoot().listMeshes()[0].listPrimitives()[0];
  assert.deepEqual([...primitive.getIndices()!.getArray()!], [0, 1, 3, 3, 1, 2]);
});

test("allows absent colors and UVs and skips empty sections", () => {
  const { mesh } = fixture();
  mesh.colors = [];
  mesh.uvs = [];
  mesh.sections[0].primitives = 0;
  const document = exportStaticMesh(mesh);
  const primitive = document.getRoot().listMeshes()[0].listPrimitives()[0];
  assert.equal(primitive.getMaterial()!.getName(), "Material1");
  assert.equal(primitive.getAttribute("COLOR_0"), null);
  assert.equal(primitive.getAttribute("TEXCOORD_0"), null);
  assert.equal(primitive.getMaterial()!.getAlphaMode(), "OPAQUE");
});

test("normalizes vertex normals and supplies a finite fallback for zero normals", () => {
  const { mesh } = fixture();
  mesh.vertices[0].normal = { x: 3, y: 0, z: 0 };
  mesh.vertices[1].normal = { x: 0, y: 0, z: 0 };
  const normal = exportStaticMesh(mesh).getRoot().listMeshes()[0].listPrimitives()[0].getAttribute("NORMAL")!;
  assert.deepEqual(normal.getElement(0, []).map((v) => v || 0), [0, 0, 1]);
  assert.deepEqual(normal.getElement(1, []), [0, 1, 0]);
});

test("uses 32-bit indices for the last vertex of a full UE vertex buffer", async () => {
  const { mesh } = fixture();
  const vertex = mesh.vertices[0];
  mesh.vertices = Array.from({ length: 65536 }, () => vertex);
  mesh.colors = [];
  mesh.uvs = [];
  mesh.indices = [0, 1, 65535];
  mesh.sections = [{ strip: 0, firstIndex: 0, minVertex: 0, maxVertex: 65535, triangles: 1, primitives: 1 }];
  const document = await readGltf(await writeGltf(exportStaticMesh(mesh)));
  const indices = document.getRoot().listMeshes()[0].listPrimitives()[0].getIndices()!;
  assert.ok(indices.getArray() instanceof Uint32Array);
  assert.deepEqual([...indices.getArray()!], [0, 1, 65535]);
});

test("rejects invalid scales, geometry, streams and image formats", () => {
  for (const scale of [0, -1, NaN, Infinity]) assert.throws(() => exportStaticMesh(fixture().mesh, { scale }), GltfError);
  const changes: ((mesh: StaticMesh) => void)[] = [
    (m) => { m.vertices = []; },
    (m) => { m.sections = []; },
    (m) => { m.indices[0] = 100; },
    (m) => { m.indices[0] = -1; },
    (m) => { m.indices[0] = 0.5; },
    (m) => { m.sections[0].firstIndex = 100; },
    (m) => { m.sections[0].primitives = -1; },
    (m) => { m.vertices[0].position.x = Infinity; },
    (m) => { m.vertices[0].normal.x = NaN; },
    (m) => { m.uvs[0].coordinates.pop(); },
    (m) => { m.uvs[0].coordinates[0].u = NaN; },
    (m) => { m.colors.pop(); },
  ];
  for (const change of changes) {
    const { mesh } = fixture();
    change(mesh);
    assert.throws(() => exportStaticMesh(mesh), GltfError);
  }
  const { mesh, materials } = fixture();
  materials[0].texture = { name: "Unsupported", mimeType: "image/bmp", data: new Uint8Array() };
  assert.throws(() => exportStaticMesh(mesh, { materials }), GltfError);
  materials[0].texture.mimeType = "image/png";
  mesh.uvs = [];
  assert.throws(() => exportStaticMesh(mesh, { materials }), GltfError);
});
