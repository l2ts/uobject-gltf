# @l2ts/uobject-gltf

import and export Unreal Engine 1 and 2 static meshes as glTF and GLB with [@l2ts/uobject](https://github.com/l2ts/uobject)

## Usage

```bash
npm install @l2ts/uobject-gltf
```

### Import

```ts
import { readFile, writeFile } from "node:fs/promises";
import { build, findExport, parse } from "@l2ts/upackage";
import { readStaticMesh, relocators, writeStaticMesh } from "@l2ts/uobject";
import { importStaticMesh, readGltf } from "@l2ts/uobject-gltf";

const pkg = parse(await readFile("Props.usx"));
const ref = findExport(pkg, "Barrel");

const document = await readGltf(await readFile("chair.glb"));
const { mesh, materials } = importStaticMesh(document, { template: readStaticMesh(pkg, ref) });
console.log(materials.map((material) => material.name));

pkg.exports[ref - 1]!.data = writeStaticMesh(pkg, ref, mesh);
await writeFile("Props.usx", build(pkg, { relocators }));
```

### Export

```ts
import { readFile, writeFile } from "node:fs/promises";
import { findExport, parse } from "@l2ts/upackage";
import { readStaticMesh } from "@l2ts/uobject";
import { exportStaticMesh, writeGltf } from "@l2ts/uobject-gltf";

const pkg = parse(await readFile("Props.usx"));
const mesh = readStaticMesh(pkg, findExport(pkg, "Barrel"));
const document = exportStaticMesh(mesh, { name: "Barrel" });
await writeFile("barrel.glb", await writeGltf(document));
```

`writeGltf(document)` returns GLB bytes, including supplied images. For a `.gltf` and external resource files:

```ts
const { json, resources } = await writeGltf(document, "gltf");
await writeFile("barrel.gltf", JSON.stringify(json, null, 2));
for (const [uri, data] of Object.entries(resources)) await writeFile(uri, data);
```
