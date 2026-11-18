import assert from "node:assert/strict";
import { test } from "node:test";
import { Document, Primitive, WebIO } from "@gltf-transform/core";
import { addName, build, parse, writeProperties, type Package } from "@ritsuwastaken/upackage";
import { readStaticMesh, relocators, writeStaticMesh, type StaticMesh } from "@ritsuwastaken/uobject";
import { GltfError, importStaticMesh, readGltf } from "../src/index.ts";

const quad = (options: { materials?: number; mode?: number; matrix?: number[]; scale?: [number, number, number] } = {}) => {
  const document = new Document();
  const buffer = document.createBuffer();
  const mesh = document.createMesh("Quad");
  const positions = document.createAccessor().setType("VEC3").setBuffer(buffer).setArray(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]));
  const normals = document.createAccessor().setType("VEC3").setBuffer(buffer).setArray(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]));
  const uvs = document.createAccessor().setType("VEC2").setBuffer(buffer).setArray(new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]));
  const halves = options.materials === 2 ? [[0, 1, 2], [0, 2, 3]] : [[0, 1, 2, 0, 2, 3]];
  halves.forEach((list, i) => {
    const primitive = document.createPrimitive().setAttribute("POSITION", positions).setAttribute("NORMAL", normals).setAttribute("TEXCOORD_0", uvs);
    if (options.mode === Primitive.Mode.TRIANGLE_STRIP) primitive.setMode(Primitive.Mode.TRIANGLE_STRIP).setIndices(document.createAccessor().setType("SCALAR").setBuffer(buffer).setArray(new Uint16Array([0, 1, 3, 2])));
    else primitive.setIndices(document.createAccessor().setType("SCALAR").setBuffer(buffer).setArray(new Uint16Array(list)));
    primitive.setMaterial(document.createMaterial(`Paint${i}`));
    mesh.addPrimitive(primitive);
  });
  const node = document.createNode("Quad").setMesh(mesh);
  if (options.matrix) node.setMatrix(options.matrix as never);
  if (options.scale) node.setScale(options.scale);
  document.createScene().addChild(node);
  return document;
};

const facing = (mesh: StaticMesh) => {
  const results: number[] = [];
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => mesh.vertices[mesh.indices[t + k]!]!);
    const u = [b!.position.x - a!.position.x, b!.position.y - a!.position.y, b!.position.z - a!.position.z];
    const v = [c!.position.x - a!.position.x, c!.position.y - a!.position.y, c!.position.z - a!.position.z];
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    results.push(Math.sign(n[0]! * a!.normal.x + n[1]! * a!.normal.y + n[2]! * a!.normal.z));
  }
  return results;
};

test("converts axes, scale and winding to the engine's", () => {
  const { mesh, materials } = importStaticMesh(quad(), { scale: 10 });
  assert.equal(mesh.vertices.length, 4);
  assert.deepEqual(mesh.vertices.map((v) => v.normal), Array(4).fill({ x: 1, y: 0, z: 0 }));
  assert.deepEqual(mesh.vertices[1]!.position, { x: 0, y: -10, z: 0 });
  assert.deepEqual(mesh.vertices[2]!.position, { x: 0, y: -10, z: 10 });
  assert.deepEqual(facing(mesh), [-1, -1]);
  assert.deepEqual(mesh.uvs[0]!.coordinates[0], { u: 0, v: 1 });
  assert.deepEqual(materials, [{ name: "Paint0" }]);
  assert.deepEqual(mesh.bounds, { min: { x: 0, y: -10, z: 0 }, max: { x: 0, y: 0, z: 10 }, valid: true });
  assert.equal(mesh.wireframe.length, 10);
});

test("makes one section per material", () => {
  const { mesh, materials } = importStaticMesh(quad({ materials: 2 }));
  assert.deepEqual(materials.map((m) => m.name), ["Paint0", "Paint1"]);
  assert.deepEqual(mesh.sections.map((s) => [s.firstIndex, s.triangles, s.minVertex, s.maxVertex]), [[0, 1, 0, 2], [3, 1, 0, 3]]);
  assert.deepEqual(mesh.triangles.map((t) => t.material), [0, 1]);
});

test("reads triangle strips and keeps winding under mirroring transforms", () => {
  assert.deepEqual(facing(importStaticMesh(quad({ mode: Primitive.Mode.TRIANGLE_STRIP })).mesh), [-1, -1]);
  const mirrored = importStaticMesh(quad({ scale: [-1, 1, 1] })).mesh;
  assert.deepEqual(facing(mirrored), [-1, -1]);
  assert.equal(mirrored.vertices[0]!.normal.x, 1);
});

test("reads glb and gltf files", async () => {
  const io = new WebIO();
  const glb = await io.writeBinary(quad());
  assert.equal(importStaticMesh(await readGltf(glb)).mesh.triangles.length, 2);
  const { json, resources } = await io.writeJSON(quad());
  assert.equal(importStaticMesh(await readGltf(new TextEncoder().encode(JSON.stringify(json)), resources)).mesh.triangles.length, 2);
});

test("refuses scenes without triangles", () => {
  const document = new Document();
  document.createScene().addChild(document.createNode("Empty"));
  assert.throws(() => importStaticMesh(document), GltfError);
});

test("writes into a package and reads back after building", () => {
  const pkg: Package = { version: 129, licensee: 0, flags: 1, guid: new Uint8Array(16), generations: [], names: [], imports: [], exports: [], trailer: new Uint8Array() };
  addName(pkg, "None");
  const core = addName(pkg, "Core");
  pkg.imports.push({ classPackage: core, className: addName(pkg, "Package"), outer: 0, name: addName(pkg, "Engine") });
  pkg.imports.push({ classPackage: core, className: addName(pkg, "Class"), outer: -1, name: addName(pkg, "StaticMesh") });
  pkg.exports.push({ class: -2, super: 0, outer: 0, name: addName(pkg, "Quad"), flags: 0, data: writeProperties(pkg, []), offset: 0 });
  const { mesh } = importStaticMesh(quad({ materials: 2 }), { template: { ...importStaticMesh(quad()).mesh, collision: { triangles: [], nodes: [], scale: { x: 1, y: 1, z: 1 } }, internalVersion: 9, physics: 0, authenticationKey: 0 } });
  pkg.exports[0]!.data = writeStaticMesh(pkg, 1, mesh);
  addName(pkg, "Moves the mesh");
  assert.deepEqual(readStaticMesh(parse(build(pkg, { relocators })), 1), mesh);
});

test("keeps the template's layout data", () => {
  const extra = new Uint8Array(42).fill(7);
  const { mesh } = importStaticMesh(quad(), { template: { ...importStaticMesh(quad()).mesh, collision: { triangles: [], nodes: [], lazy: true }, extra, internalVersion: 8, physics: 3, authenticationKey: 5, trailer: { coordinates: [{ u: 1, v: 1 }], extra: new Uint8Array(16) } } });
  assert.equal(mesh.extra, extra);
  assert.equal(mesh.collision.lazy, true);
  assert.equal(mesh.collision.scale, undefined);
  assert.deepEqual([mesh.internalVersion, mesh.physics, mesh.authenticationKey], [8, 3, 5]);
  assert.deepEqual(mesh.trailer?.coordinates, []);
});
