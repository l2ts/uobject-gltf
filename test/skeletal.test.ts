import assert from "node:assert/strict";
import { test } from "node:test";
import type { MeshAnimation, SkeletalMesh } from "@l2ts/uobject";
import { exportSkeletalMesh, GltfError, readGltf, writeGltf } from "../src/index.ts";

const fixture = () => {
  const raw: SkeletalMesh["raw"] = {
    points: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }],
    wedges: [{ vertex: 0, u: 0, v: 0 }, { vertex: 1, u: 1, v: 0 }, { vertex: 2, u: 0, v: 1 }],
    faces: [{ wedges: [0, 1, 2], material: 0, auxMaterial: 0, smoothingGroups: 1 }],
    influences: [
      { vertex: 0, bone: 0, weight: 2 },
      { vertex: 1, bone: 0, weight: 1 },
      { vertex: 1, bone: 1, weight: 3 },
      { vertex: 2, bone: 1, weight: 1 },
    ],
    collapseWedges: [],
    faceLevels: [],
  };
  const boneDefaults = { flags: 0, length: 0, size: { x: 0, y: 0, z: 0 }, children: 0 };
  const mesh: SkeletalMesh = {
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 }, valid: true },
    sphere: { center: { x: 0, y: 0, z: 0 }, radius: 1 },
    version: 1,
    modelVertices: 3,
    vertices: [],
    materials: [0],
    scale: { x: 1, y: 1, z: 1 },
    origin: { x: 0, y: 0, z: 0 },
    rotation: { pitch: 0, yaw: 0, roll: 0 },
    faceLevels: [],
    lodFaces: raw.faces,
    collapseWedges: [],
    lodWedges: raw.wedges,
    meshMaterials: [{ flags: 0, material: 0 }],
    lod: { scaleMax: 1, hysteresis: 0, strength: 0, minVertices: 0, morph: 0, zDisplace: 0 },
    points: raw.points,
    bones: [
      { ...boneDefaults, name: "Root", parent: 0, position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 }, children: 1 },
      { ...boneDefaults, name: "Arm", parent: 0, position: { x: 1, y: 0, z: 0 }, orientation: { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 } },
    ],
    defaultAnimation: 0,
    skeletalDepth: 2,
    multiBlends: [],
    weights: [],
    tagAliases: [],
    tagNames: [],
    tagCoords: [],
    defaultRefMesh: 0,
    raw,
    lods: [{
      ...structuredClone(raw),
      skinningStream: [],
      smoothVertices: [],
      smoothStreamWedges: 0,
      smoothSections: [],
      rigidSections: [],
      smoothIndices: [],
      rigidIndices: [],
      rigidVertices: [],
      revisions: { smooth: 0, rigid: 0, stream: 0 },
      partial: 0,
      streamCallback: 0,
      displayFactor: 1,
      hysteresis: 0,
      duplicateVertices: 0,
      maxInfluences: 2,
      uniqueSubset: 0,
      smoothing: 1,
    }],
  };
  const track = { flags: 0, rotations: [{ x: 0, y: 0, z: 0, w: 1 }], positions: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 2, z: 0 }], times: [0, 30] };
  const animation: MeshAnimation = {
    version: 1, bones: [{ name: "arm", parent: 0, flags: 0 }, { name: "root", parent: -1, flags: 0 }],
    motions: [{ rootSpeed: { x: 0, y: 0, z: 0 }, trackTime: 60, startBone: 0, version: 0, boneIndices: [1, 0], tracks: [structuredClone(track), structuredClone(track)], root: structuredClone(track) }],
    sequences: [{ name: "Move", bookmark: 0, groups: [], startFrame: 0, frames: 30, rate: 30, notifies: [{ time: 0.5, function: "Step", object: 0 }] }],
  };
  return { mesh, animation };
};
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);

test("smooths UV seams in selected raw sections with a uniform smoothing mask", () => {
  const { mesh } = fixture();
  mesh.raw.points.push({ x: 0, y: 0, z: 1 });
  mesh.raw.influences.push({ vertex: 3, bone: 1, weight: 1 });
  mesh.raw.wedges.push({ vertex: 0, u: 1, v: 1 }, { vertex: 3, u: 0, v: 1 });
  mesh.raw.faces.push(
    { wedges: [3, 4, 1], material: 0, auxMaterial: 0, smoothingGroups: 1 },
    { wedges: [0, 1, 2], material: 2, auxMaterial: 0, smoothingGroups: 1 },
  );
  const primitives = (smoothNormalSlots?: number[]) => exportSkeletalMesh(mesh, { smoothNormalSlots })
    .getRoot().listMeshes()[0].listPrimitives();
  const normal = (primitive: ReturnType<typeof primitives>[number], wedge: number) =>
    primitive.getAttribute("NORMAL")!.getElement(wedge, []);
  const [plain] = primitives();
  const [smoothed, other] = primitives([0]);
  assert.notDeepEqual(normal(plain, 0), normal(plain, 3));
  assert.deepEqual(normal(smoothed, 0), normal(smoothed, 3));
  near(normal(smoothed, 0)[0], Math.SQRT1_2);
  near(normal(smoothed, 0)[1], -Math.SQRT1_2);
  assert.deepEqual(normal(other, 0), normal(plain, 0));
  assert.notDeepEqual(smoothed.getAttribute("TEXCOORD_0")!.getElement(0, []),
    smoothed.getAttribute("TEXCOORD_0")!.getElement(3, []));

  mesh.raw.faces[1].smoothingGroups = 2;
  const [mixed] = primitives([0]);
  assert.deepEqual(normal(mixed, 0), normal(plain, 0));
  assert.deepEqual(normal(mixed, 3), normal(plain, 3));
});

const translation = (animation: ReturnType<typeof exportSkeletalMesh>, name: string) => {
  const channel = animation.getRoot().listAnimations()[0].listChannels()
    .find((channel) => channel.getTargetNode()!.getName() === name && channel.getTargetPath() === "translation");
  assert.ok(channel, `Missing translation channel for ${name}`);
  return channel.getSampler()!;
};

test("exports skin weights, hierarchy and inverse binds in the converted coordinate system", async () => {
  const { mesh } = fixture();
  const before = structuredClone(mesh);
  const doc = exportSkeletalMesh(mesh, { scale: 1, meshTransform: false });
  const skin = doc.getRoot().listSkins()[0];
  const joints = skin.listJoints();
  assert.equal(joints[1].getParentNode(), joints[0]);
  const childMatrix = joints[1].getWorldMatrix();
  [-1, 0, 0].forEach((value, i) => near(childMatrix[12 + i], value));
  const primitive = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  assert.deepEqual(primitive.getAttribute("JOINTS_0")!.getElement(1, []), [1, 0, 0, 0]);
  assert.deepEqual(primitive.getAttribute("WEIGHTS_0")!.getElement(1, []), [0.75, 0.25, 0, 0]);
  assert.deepEqual(primitive.getAttribute("POSITION")!.getElement(2, []), [-1, 0, 0]);
  for (let i = 0; i < joints.length; i++) {
    const world = joints[i].getWorldMatrix();
    const inverse = skin.getInverseBindMatrices()!.getElement(i, []);
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        const value = [0, 1, 2, 3].reduce((sum, k) => sum + world[k * 4 + row] * inverse[col * 4 + k], 0);
        near(value, row === col ? 1 : 0);
      }
    }
  }
  const reread = await readGltf(await writeGltf(doc));
  assert.equal(reread.getRoot().listSkins()[0].listJoints().length, 2);
  assert.deepEqual(mesh, before);
});

test("exports name-mapped animations with frame timing, constant tracks, loop closure and notifies", async () => {
  const { mesh, animation } = fixture();
  animation.motions[0].tracks[0].positions[1].y = 3;
  const before = structuredClone(animation);
  const doc = exportSkeletalMesh(mesh, { animation, scale: 1, loop: true });
  const clip = doc.getRoot().listAnimations()[0];
  assert.equal(clip.listChannels().length, 4);
  const root = translation(doc, "Root");
  assert.deepEqual([...root.getInput()!.getArray()!], [0, 0.5, 1]);
  assert.deepEqual(root.getOutput()!.getElement(1, []), [-3, 0, 0]);
  root.getOutput()!.getElement(2, []).forEach((v) => near(v, 0));
  const rotation = clip.listChannels().find((channel) => channel.getTargetPath() === "rotation")!.getSampler()!;
  assert.deepEqual([...rotation.getInput()!.getArray()!], [0, 1]);
  assert.deepEqual(rotation.getOutput()!.getElement(0, []), rotation.getOutput()!.getElement(1, []));
  assert.deepEqual(clip.getExtras().notifies, animation.sequences[0].notifies);
  assert.equal((await readGltf(await writeGltf(doc))).getRoot().listAnimations().length, 1);
  assert.deepEqual(animation, before);
});

test("supports explicit LOD selection and preserves mesh scale, origin and rotation", () => {
  const { mesh } = fixture();
  mesh.lods[0].points[1].x = 2;
  mesh.scale = { x: 2, y: 3, z: 4 };
  mesh.origin = { x: 1, y: 2, z: 3 };
  mesh.rotation.yaw = 16384;
  const doc = exportSkeletalMesh(mesh, { scale: 1, lod: 0 });
  const point = doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute("POSITION")!.getElement(1, []);
  [0, 0, 2].forEach((value, i) => near(point[i], value));
  const transform = doc.getRoot().getDefaultScene()!.listChildren().find((node) => node.getName() === "MeshTransform")!;
  assert.deepEqual(transform.getScale(), [3, 4, 2]);
  assert.deepEqual(transform.listChildren()[0].getTranslation(), [2, -3, -1]);
  near(transform.getRotation()[1], -Math.SQRT1_2);
  assert.throws(() => exportSkeletalMesh(mesh, { lod: 1 }), /unavailable/);
});

test("keeps all influence sets instead of discarding weights beyond four", () => {
  const { mesh } = fixture();
  for (let i = 2; i < 6; i++) mesh.bones.push({ ...mesh.bones[1], name: `Bone${i}` });
  mesh.raw.influences = mesh.raw.points.flatMap((_, vertex) => mesh.bones.map((_, bone) => ({ vertex, bone, weight: bone + 1 })));
  const primitive = exportSkeletalMesh(mesh).getRoot().listMeshes()[0].listPrimitives()[0];
  assert.deepEqual(primitive.getAttribute("JOINTS_1")!.getElement(0, []), [1, 0, 0, 0]);
  const weights = [0, 1].flatMap((set) => primitive.getAttribute(`WEIGHTS_${set}`)!.getElement(0, []));
  near(weights.reduce((a, b) => a + b, 0), 1);
});

test("rejects malformed skeletons, geometry, weights and animation timing", () => {
  const changes = [
    (m: SkeletalMesh) => { m.bones[1].parent = 1; },
    (m: SkeletalMesh) => { m.bones[1].orientation.w = NaN; },
    (m: SkeletalMesh) => { m.raw.faces[0].wedges[0] = 99; },
    (m: SkeletalMesh) => { m.raw.influences[0].weight = -1; },
    (m: SkeletalMesh) => { m.raw.influences = []; },
    (m: SkeletalMesh) => { m.raw.wedges[0].u = Infinity; },
  ];
  for (const change of changes) {
    const { mesh } = fixture();
    change(mesh);
    assert.throws(() => exportSkeletalMesh(mesh), GltfError);
  }
  const { mesh, animation } = fixture();
  assert.throws(() => exportSkeletalMesh(mesh, { animation, sequences: ["Absent"] }), /Unknown/);
  animation.motions[0].tracks[0].times = [20, 10];
  assert.throws(() => exportSkeletalMesh(mesh, { animation }), /must increase/);
});

test("uses the first matching animation name and allows explicit bone mapping", () => {
  const { mesh, animation } = fixture();
  animation.bones.push({ ...animation.bones[0] });
  animation.motions[0].boneIndices.push(0);
  animation.motions[0].tracks[0].positions[1].y = 3;
  const defaults = exportSkeletalMesh(mesh, { animation, scale: 1 });
  const mapped = exportSkeletalMesh(mesh, { animation, scale: 1, boneMap: { Arm: 2 } });
  assert.deepEqual(translation(defaults, "Arm").getOutput()!.getElement(1, []), [-2, 0, 0]);
  assert.deepEqual(translation(mapped, "Arm").getOutput()!.getElement(1, []), [-3, 0, 0]);
});
