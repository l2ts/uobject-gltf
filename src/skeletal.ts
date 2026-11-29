import { Document, type Accessor, type Node, type vec4 } from "@gltf-transform/core";
import type { AnimTrack, MeshAnimation, Quat, SkeletalMesh } from "@l2ts/uobject";
import { GltfError } from "./error.ts";
import { exportGeometry } from "./export.ts";
import type { ImportedMaterial } from "./import.ts";

export interface SkeletalMeshExportOptions {
  name?: string;
  scale?: number;
  lod?: number;
  materials?: ImportedMaterial[];
  animation?: MeshAnimation;
  sequences?: string[];
  boneMap?: Record<string, number>;
  loop?: boolean;
  meshTransform?: boolean;
  smoothNormalSlots?: readonly number[];
}

type V3 = [number, number, number];
const finite = (values: number[], label: string) => {
  if (!values.every(Number.isFinite)) throw new GltfError(`${label} contains non-finite values`);
};
const floats = (values: number[]): Float32Array => {
  const result = new Float32Array(values);
  if (!result.every(Number.isFinite)) throw new GltfError("Skin or animation values exceed float32 range");
  return result;
};
const position = ({ x, y, z }: { x: number; y: number; z: number }, scale: number): V3 => {
  const value: V3 = [-y / scale, z / scale, x / scale];
  finite(value, "Position");
  return value;
};
const rotation = (q: Quat, root: boolean): vec4 => {
  const value: vec4 = [-q.y, q.z, q.x, q.w];
  finite(value, "Rotation");
  const length = Math.hypot(...value);
  if (!length) throw new GltfError("Rotation has zero length");
  return value.map((v, i) => v / length * (root && i < 3 ? -1 : 1)) as vec4;
};
const product = (a: vec4, b: vec4): vec4 => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

export function exportSkeletalMesh(mesh: SkeletalMesh, options: SkeletalMeshExportOptions = {}): Document {
  const scale = options.scale ?? 52.5;
  if (!Number.isFinite(scale) || scale <= 0) throw new GltfError("Scale must be a positive finite number");
  if (!mesh.bones.length || mesh.bones.length > 65536) throw new GltfError("Invalid skeleton size");
  const source = options.lod === undefined ? mesh.raw : mesh.lods[options.lod];
  if (options.lod !== undefined && (!Number.isInteger(options.lod) || options.lod < 0)) throw new GltfError("Invalid LOD index");
  if (!source?.points.length || !source.wedges.length || !source.faces.length) throw new GltfError("The requested mesh geometry is unavailable");
  const names = new Set<string>();
  mesh.bones.forEach((bone, i) => {
    if (names.has(bone.name.toLowerCase())) throw new GltfError(`Duplicate bone ${bone.name}`);
    names.add(bone.name.toLowerCase());
    if (!Number.isInteger(bone.parent) || (i === 0 ? bone.parent !== 0 && bone.parent !== -1 : bone.parent < 0 || bone.parent >= i)) throw new GltfError(`Invalid parent for bone ${bone.name}`);
  });
  const influences = source.points.map(() => new Map<number, number>());
  for (const { vertex, bone, weight } of source.influences) {
    if (!Number.isInteger(vertex) || !influences[vertex] || !Number.isInteger(bone) || bone < 0 || bone >= mesh.bones.length || !Number.isFinite(weight) || weight < 0) throw new GltfError("Invalid skin influence");
    influences[vertex].set(bone, (influences[vertex].get(bone) ?? 0) + weight);
  }
  const skinWeights = influences.map((items) => {
    const sorted = [...items].filter(([, weight]) => weight > 0).sort((a, b) => b[1] - a[1]);
    const total = sorted.reduce((sum, [, weight]) => sum + weight, 0);
    if (!Number.isFinite(total)) throw new GltfError("Skin weights overflow");
    return sorted.map(([bone, weight]) => [bone, weight / total]);
  });
  const vertices = source.wedges.map((wedge) => {
    const p = source.points[wedge.vertex];
    if (!Number.isInteger(wedge.vertex) || !p || !skinWeights[wedge.vertex].length) throw new GltfError("Mesh wedge references an invalid or unweighted point");
    finite([p.x, p.y, p.z, wedge.u, wedge.v], "Vertex");
    return { position: p, normal: { x: 0, y: 0, z: 0 } };
  });
  const groups = new Map<number, number[]>();
  const smoothSlots = new Set(options.smoothNormalSlots);
  const smoothGroups = new Map<number, { mask: number; byPoint: Map<number, { x: number; y: number; z: number }> }>();
  for (const face of source.faces) {
    if (!Number.isInteger(face.material) || face.material < 0 || face.material > 65535) throw new GltfError("Invalid face material");
    if (face.wedges.some((i) => !Number.isInteger(i) || !vertices[i])) throw new GltfError("Face references a missing wedge");
    const [a, b, c] = face.wedges.map((i) => vertices[i].position);
    const ab = [b.x - a.x, b.y - a.y, b.z - a.z];
    const ac = [c.x - a.x, c.y - a.y, c.z - a.z];
    const n = { x: ab[1] * ac[2] - ab[2] * ac[1], y: ab[2] * ac[0] - ab[0] * ac[2], z: ab[0] * ac[1] - ab[1] * ac[0] };
    for (const i of face.wedges) {
      vertices[i].normal.x -= n.x;
      vertices[i].normal.y -= n.y;
      vertices[i].normal.z -= n.z;
    }
    if (!groups.has(face.material)) groups.set(face.material, []);
    groups.get(face.material)!.push(...face.wedges);
    if ("smoothingGroups" in face && smoothSlots.has(face.material)) {
      let group = smoothGroups.get(face.material);
      if (!group) {
        group = { mask: face.smoothingGroups, byPoint: new Map() };
        smoothGroups.set(face.material, group);
      }
      if (group.mask !== face.smoothingGroups) group.mask = 0;
      if (group.mask) {
        for (const wedge of face.wedges) {
          const point = source.wedges[wedge].vertex;
          const normal = group.byPoint.get(point) ?? { x: 0, y: 0, z: 0 };
          normal.x -= n.x;
          normal.y -= n.y;
          normal.z -= n.z;
          group.byPoint.set(point, normal);
        }
      }
    }
  }
  const sectionNormals = new Map<number, Map<number, { x: number; y: number; z: number }>>();
  for (const [slot, { mask, byPoint }] of smoothGroups) {
    if (!mask) continue;
    const overrides = new Map<number, { x: number; y: number; z: number }>();
    for (const wedge of groups.get(slot)!) {
      const normal = byPoint.get(source.wedges[wedge].vertex)!;
      if (normal.x || normal.y || normal.z) overrides.set(wedge, normal);
    }
    sectionNormals.set(slot, overrides);
  }
  const indices: number[] = [];
  const sections = Array.from({ length: [...groups.keys()].reduce((max, slot) => Math.max(max, slot), 0) + 1 }, (_, slot) => {
    const values = groups.get(slot) ?? [];
    const section = { strip: 0, firstIndex: indices.length, minVertex: 0, maxVertex: vertices.length - 1, triangles: values.length / 3, primitives: values.length / 3 };
    for (const value of values) indices.push(value);
    return section;
  });
  const document = exportGeometry({ vertices, uvs: [{ coordinates: source.wedges.map(({ u, v }) => ({ u, v })), index: 0, revision: 0 }], colors: [], sections, indices }, { name: options.name ?? "SkeletalMesh", scale, materials: options.materials }, sectionNormals);
  const root = document.getRoot();
  const scene = root.getDefaultScene()!;
  const meshNode = scene.listChildren()[0];
  const buffer = root.listBuffers()[0];
  const accessor = (type: "MAT4" | "VEC4" | "VEC3" | "SCALAR", values: number[], integer = false): Accessor => {
    finite(values, "Skin or animation");
    return document.createAccessor().setBuffer(buffer).setType(type).setArray(integer ? new Uint16Array(values) : floats(values));
  };
  const bones = mesh.bones.map((bone, i) => document.createNode(bone.name).setTranslation(position(bone.position, scale)).setRotation(rotation(bone.orientation, i === 0)));
  bones.forEach((bone, i) => { if (i) bones[mesh.bones[i].parent].addChild(bone); });
  scene.addChild(bones[0]);
  const matrices = bones.flatMap((bone) => {
    const m = bone.getWorldMatrix();
    return [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0,
      -(m[0] * m[12] + m[1] * m[13] + m[2] * m[14]),
      -(m[4] * m[12] + m[5] * m[13] + m[6] * m[14]),
      -(m[8] * m[12] + m[9] * m[13] + m[10] * m[14]), 1];
  });
  const skin = document.createSkin().setSkeleton(bones[0]).setInverseBindMatrices(accessor("MAT4", matrices));
  bones.forEach((bone) => skin.addJoint(bone));
  meshNode.setSkin(skin);
  const sets = Math.ceil(source.wedges.reduce((max, w) => Math.max(max, skinWeights[w.vertex].length), 0) / 4);
  for (let set = 0; set < sets; set++) {
    const joints: number[] = [];
    const weights: number[] = [];
    for (const wedge of source.wedges) {
      for (let i = 0; i < 4; i++) {
        const influence = skinWeights[wedge.vertex][set * 4 + i];
        joints.push(influence?.[0] ?? 0);
        weights.push(influence?.[1] ?? 0);
      }
    }
    const jointAccessor = accessor("VEC4", joints, true);
    const weightAccessor = accessor("VEC4", weights);
    root.listMeshes()[0].listPrimitives().forEach((p) => p.setAttribute(`JOINTS_${set}`, jointAccessor).setAttribute(`WEIGHTS_${set}`, weightAccessor));
  }
  if (options.meshTransform !== false) {
    const { pitch, yaw, roll } = mesh.rotation;
    finite([pitch, yaw, roll, mesh.scale.x, mesh.scale.y, mesh.scale.z], "Mesh transform");
    const angle = Math.PI / 65536;
    const q = product(product([0, 0, Math.sin(yaw * angle), Math.cos(yaw * angle)], [0, -Math.sin(pitch * angle), 0, Math.cos(pitch * angle)]), [-Math.sin(roll * angle), 0, 0, Math.cos(roll * angle)]);
    const transform = document.createNode("MeshTransform").setRotation(rotation({ x: q[0], y: q[1], z: q[2], w: q[3] }, true)).setScale([mesh.scale.y, mesh.scale.z, mesh.scale.x]);
    const origin = position(mesh.origin, scale).map((v) => -v) as V3;
    const offset = document.createNode("MeshOrigin").setTranslation(origin);
    scene.removeChild(bones[0]).addChild(transform);
    transform.addChild(offset);
    offset.addChild(bones[0]);
  }
  if (options.animation) appendAnimations(document, mesh, bones, options.animation, scale, options);
  return document;
}

function appendAnimations(document: Document, mesh: SkeletalMesh, bones: Node[], source: MeshAnimation, scale: number, options: SkeletalMeshExportOptions) {
  const byName = new Map<string, number>();
  source.bones.forEach((bone, i) => {
    const name = bone.name.toLowerCase();
    if (!byName.has(name)) byName.set(name, i);
  });
  for (const name of options.sequences ?? []) {
    if (!source.sequences.some((s) => s.name === name)) throw new GltfError(`Unknown animation sequence ${name}`);
  }
  source.sequences.forEach((sequence, sequenceIndex) => {
    if (options.sequences && !options.sequences.includes(sequence.name)) return;
    if (!Number.isInteger(sequence.frames) || sequence.frames < 1 || !Number.isFinite(sequence.rate) || sequence.rate <= 0) throw new GltfError(`Invalid timing for ${sequence.name}`);
    const motion = source.motions[sequenceIndex];
    if (!motion || !Number.isFinite(motion.trackTime) || motion.trackTime < 0) throw new GltfError(`Missing or invalid motion for ${sequence.name}`);
    const duration = sequence.frames / sequence.rate;
    const output = document.createAnimation(sequence.name).setExtras({ frames: sequence.frames, rate: sequence.rate, notifies: structuredClone(sequence.notifies) });
    mesh.bones.forEach((bone, boneIndex) => {
      const animationBone = options.boneMap?.[bone.name] ?? byName.get(bone.name.toLowerCase());
      if (animationBone === undefined) return;
      if (!Number.isInteger(animationBone) || !source.bones[animationBone]) throw new GltfError(`Invalid animation bone for ${bone.name}`);
      const trackIndex = motion.boneIndices.length ? motion.boneIndices[animationBone] : animationBone;
      if (trackIndex === -1) return;
      const track = trackIndex === undefined ? undefined : motion.tracks[trackIndex];
      if (!track) throw new GltfError(`Missing track for ${bone.name} in ${sequence.name}`);
      const channel = (path: "translation" | "rotation", values: number[][]) => {
        if (!values.length) return;
        const times = trackTimes(track, values.length, motion.trackTime, duration);
        if (times[0] > 0) { times.unshift(0); values.unshift([...values[0]]); }
        if (times[times.length - 1] < duration) {
          times.push(duration);
          values.push([...(options.loop ? values[0] : values[values.length - 1])]);
        }
        const buffer = document.getRoot().listBuffers()[0];
        const inputTimes = floats(times);
        if (inputTimes.some((time, i) => i > 0 && time <= inputTimes[i - 1])) throw new GltfError("Animation duration is too small for its keys");
        const input = document.createAccessor().setBuffer(buffer).setType("SCALAR").setArray(inputTimes);
        const outputValues = document.createAccessor().setBuffer(buffer).setType(path === "translation" ? "VEC3" : "VEC4").setArray(floats(values.flat()));
        const sampler = document.createAnimationSampler().setInput(input).setOutput(outputValues).setInterpolation("LINEAR");
        output.addSampler(sampler).addChannel(document.createAnimationChannel().setTargetNode(bones[boneIndex]).setTargetPath(path).setSampler(sampler));
      };
      channel("translation", track.positions.map((p) => position(p, scale)));
      const rotations = track.rotations.map((q) => rotation(q, boneIndex === 0));
      rotations.forEach((q, i) => {
        if (i && q.reduce((sum, v, j) => sum + v * rotations[i - 1][j], 0) < 0) q.forEach((v, j) => { q[j] = -v; });
      });
      channel("rotation", rotations);
    });
    if (!output.listChannels().length) throw new GltfError(`Animation ${sequence.name} has no matching tracks`);
  });
}

function trackTimes(track: AnimTrack, count: number, trackTime: number, duration: number): number[] {
  if (count === 1) return [0];
  if (track.times.length && track.times.length !== count) throw new GltfError("Animation times do not match the key count");
  const times = track.times.length ? track.times.map((t) => t * duration / (trackTime || duration)) : Array.from({ length: count }, (_, i) => i * duration / count);
  if (times.some((t, i) => !Number.isFinite(t) || t < 0 || t > duration || (i > 0 && Math.fround(t) <= Math.fround(times[i - 1])))) throw new GltfError("Animation key times must increase within the sequence duration");
  return times;
}
