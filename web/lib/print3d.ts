// Server-only: the current model as printer-ready files (STL and 3MF), for "Print" in the ribbon.
// Geometry comes from app/api/_lib/stl.ts (holes cut, millimetres, Z-up). Here we:
//   - drop it onto the bed (lowest point at z = 0) and centre it on X/Y,
//   - and for 3MF, weld the triangle soup into an indexed mesh and pack the standard 3MF zip.
// 3MF is what Bambu Studio opens from a link; OrcaSlicer and PrusaSlicer read it too.

/** Print bed centre for the 3MF build item (mm). Slicers' "Arrange" (A) re-centres on any bed. */
const BED_CENTRE = { x: 110, y: 110 };

type Tri = [number, number, number, number, number, number, number, number, number];

/** Read a binary STL into triangles (9 numbers each). */
export function readBinaryStl(buf: Buffer): Tri[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const count = view.getUint32(80, true);
  const tris: Tri[] = [];
  for (let i = 0; i < count; i++) {
    const o = 84 + i * 50 + 12; // skip the facet normal
    const t = new Array(9) as Tri;
    for (let k = 0; k < 9; k++) t[k] = view.getFloat32(o + k * 4, true);
    tris.push(t);
  }
  return tris;
}

function bounds(tris: Tri[]) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const t of tris) {
    for (let v = 0; v < 3; v++) {
      for (let a = 0; a < 3; a++) {
        const x = t[v * 3 + a];
        if (x < min[a]) min[a] = x;
        if (x > max[a]) max[a] = x;
      }
    }
  }
  return { min, max };
}

/** Lowest point on z = 0, centred on X/Y = (cx, cy). */
export function placeOnBed(tris: Tri[], cx = 0, cy = 0): Tri[] {
  const { min, max } = bounds(tris);
  const dx = cx - (min[0] + max[0]) / 2;
  const dy = cy - (min[1] + max[1]) / 2;
  const dz = -min[2];
  return tris.map((t) => t.map((x, i) => x + (i % 3 === 0 ? dx : i % 3 === 1 ? dy : dz)) as Tri);
}

/** Triangles → binary STL (normals recomputed). */
export function writeBinaryStl(tris: Tri[], header = "Forge model (mm)"): Buffer {
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write(header.slice(0, 79), 0, "ascii");
  buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => {
    const o = 84 + i * 50;
    const ux = t[3] - t[0], uy = t[4] - t[1], uz = t[5] - t[2];
    const vx = t[6] - t[0], vy = t[7] - t[1], vz = t[8] - t[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    [nx, ny, nz, ...t].forEach((x, k) => buf.writeFloatLE(x, o + k * 4));
    buf.writeUInt16LE(0, o + 48);
  });
  return buf;
}

const fmt = (x: number) => {
  const r = Math.round(x * 1e5) / 1e5;
  return Object.is(r, -0) ? "0" : String(r);
};

/** Triangles → 3MF model XML, with shared (welded) vertices. */
function modelXml(tris: Tri[], name: string): string {
  const index = new Map<string, number>();
  const verts: string[] = [];
  const faces: string[] = [];
  const vid = (x: number, y: number, z: number) => {
    const key = `${fmt(x)},${fmt(y)},${fmt(z)}`;
    let i = index.get(key);
    if (i === undefined) {
      i = verts.length;
      index.set(key, i);
      verts.push(`<vertex x="${fmt(x)}" y="${fmt(y)}" z="${fmt(z)}"/>`);
    }
    return i;
  };
  for (const t of tris) {
    const a = vid(t[0], t[1], t[2]);
    const b = vid(t[3], t[4], t[5]);
    const c = vid(t[6], t[7], t[8]);
    if (a !== b && b !== c && a !== c) faces.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
  }
  const safe = name.replace(/[<>&"]/g, "");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n` +
    `<metadata name="Title">${safe}</metadata>\n` +
    `<resources><object id="1" type="model" name="${safe}"><mesh><vertices>${verts.join("")}</vertices>` +
    `<triangles>${faces.join("")}</triangles></mesh></object></resources>\n` +
    `<build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 ${BED_CENTRE.x} ${BED_CENTRE.y} 0" printable="1"/></build>\n` +
    `</model>\n`
  );
}

// ---------- minimal ZIP writer (stored, no compression: every 3MF reader accepts it) ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// A real MS-DOS timestamp. All zeros (month 0, day 0) is invalid, and some zip readers reject it.
function dosStamp(d = new Date()): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function zip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const { time, date } = dosStamp();
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const crc = crc32(f.data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4); // version needed
    head.writeUInt16LE(0, 6); // flags
    head.writeUInt16LE(0, 8); // stored
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(date, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(f.data.length, 18);
    head.writeUInt32LE(f.data.length, 22);
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(0, 28);
    local.push(head, name, f.data);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0, 8);
    dir.writeUInt16LE(0, 10);
    dir.writeUInt16LE(time, 12);
    dir.writeUInt16LE(date, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(f.data.length, 20);
    dir.writeUInt32LE(f.data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, name);
    offset += 30 + name.length + f.data.length;
  }
  const dirBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dirBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dirBuf, end]);
}

/** Triangles → a 3MF package (mm). */
export function write3mf(tris: Tri[], name = "Forge model"): Buffer {
  const types =
    `<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`;
  const rels =
    `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  return zip([
    { name: "[Content_Types].xml", data: Buffer.from(types, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rels, "utf8") },
    { name: "3D/3dmodel.model", data: Buffer.from(modelXml(placeOnBed(tris), name), "utf8") },
  ]);
}
