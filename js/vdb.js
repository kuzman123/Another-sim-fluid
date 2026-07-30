/* vdb.js — an OpenVDB (.vdb) writer.

   Serialises sparse float and vec3s grids in the standard 5-4-3 tree
   configuration (root -> 32^3 internal -> 16^3 internal -> 8^3 leaf) with
   per-grid compression set to NONE, which keeps the value encoding raw and
   avoids pulling in Blosc/zlib.

   Works in both the browser and Node (the Node path is used by the test
   harness that validates output against a real OpenVDB implementation).      */
(function (global, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { global.FS = global.FS || {}; global.FS.VDB = factory(); }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const LEAF_LOG2 = 3, LEAF_DIM = 8, LEAF_SIZE = 512;      // 8^3 voxels
  const INT1_LOG2 = 4, INT1_DIM = 16, INT1_SIZE = 4096;    // 16^3 leaves   -> 128^3 voxels
  const INT2_LOG2 = 5, INT2_DIM = 32, INT2_SIZE = 32768;   // 32^3 int1     -> 4096^3 voxels
  const INT1_SPAN = LEAF_DIM * INT1_DIM;                   // 128
  const INT2_SPAN = INT1_SPAN * INT2_DIM;                  // 4096

  const FILE_VERSION = 224;
  const LIB_MAJOR = 8, LIB_MINOR = 1;

  /* ------------------------------------------------------------------ */
  /* growable little-endian byte sink                                     */
  /* ------------------------------------------------------------------ */
  class ByteWriter {
    constructor(cap) {
      this.buf = new Uint8Array(cap || 1 << 20);
      this.view = new DataView(this.buf.buffer);
      this.len = 0;
    }
    ensure(n) {
      if (this.len + n <= this.buf.length) return;
      let cap = this.buf.length;
      while (cap < this.len + n) cap *= 2;
      const nb = new Uint8Array(cap);
      nb.set(this.buf.subarray(0, this.len));
      this.buf = nb;
      this.view = new DataView(nb.buffer);
    }
    u8(v)  { this.ensure(1); this.view.setUint8(this.len, v); this.len += 1; }
    u32(v) { this.ensure(4); this.view.setUint32(this.len, v, true); this.len += 4; }
    i32(v) { this.ensure(4); this.view.setInt32(this.len, v, true); this.len += 4; }
    f32(v) { this.ensure(4); this.view.setFloat32(this.len, v, true); this.len += 4; }
    f64(v) { this.ensure(8); this.view.setFloat64(this.len, v, true); this.len += 8; }
    u64(v) { this.ensure(8); this.view.setBigUint64(this.len, BigInt(v), true); this.len += 8; }
    i64(v) { this.ensure(8); this.view.setBigInt64(this.len, BigInt(v), true); this.len += 8; }
    raw(bytes) { this.ensure(bytes.length); this.buf.set(bytes, this.len); this.len += bytes.length; }
    ascii(s) { this.ensure(s.length); for (let i = 0; i < s.length; i++) this.view.setUint8(this.len + i, s.charCodeAt(i) & 0xff); this.len += s.length; }
    /** OpenVDB strings are a uint32 byte count followed by the bytes. */
    str(s) { this.u32(s.length); this.ascii(s); }
    /** 64-bit words of a NodeMask, little-endian. */
    mask(words) { for (let i = 0; i < words.length; i++) this.u64(words[i]); }
    patchU64(at, v) { this.view.setBigUint64(at, BigInt(v), true); }
    result() { return this.buf.slice(0, this.len); }
  }

  const maskWords = (bits) => new Array(bits >> 6).fill(0n);
  const setBit = (words, n) => { words[n >> 6] |= (1n << BigInt(n & 63)); };

  /* ------------------------------------------------------------------ */
  /* Tree construction                                                    */
  /* ------------------------------------------------------------------ */

  // Local offsets follow OpenVDB's coordToOffset: (x << 2*log2) + (y << log2) + z
  const leafOffset  = (x, y, z) => ((x & 7) << 6) | ((y & 7) << 3) | (z & 7);
  const int1Offset  = (x, y, z) => (((x & (INT1_SPAN - 1)) >> LEAF_LOG2) << (2 * INT1_LOG2))
                                 + (((y & (INT1_SPAN - 1)) >> LEAF_LOG2) << INT1_LOG2)
                                 +  ((z & (INT1_SPAN - 1)) >> LEAF_LOG2);
  const int2Offset  = (x, y, z) => (((x & (INT2_SPAN - 1)) >> 7) << (2 * INT2_LOG2))
                                 + (((y & (INT2_SPAN - 1)) >> 7) << INT2_LOG2)
                                 +  ((z & (INT2_SPAN - 1)) >> 7);

  /**
   * Build the sparse node hierarchy for one grid.
   * spec: { name, comps (1 or 3), dims:[nx,ny,nz], values:Float32Array (comps per voxel,
   *         indexed i + nx*(j + ny*k)), active:Uint8Array, background, gridClass }
   */
  function buildTree(spec) {
    const [nx, ny, nz] = spec.dims;
    const comps = spec.comps;
    const active = spec.active;
    const values = spec.values;

    const leaves = new Map();   // key "x,y,z" of leaf origin -> leaf
    const lx0 = 0, ly0 = 0, lz0 = 0;

    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        const rowBase = nx * (j + ny * k);
        for (let i = 0; i < nx; i++) {
          if (!active[rowBase + i]) continue;
          const ox = (i >> 3) << 3, oy = (j >> 3) << 3, oz = (k >> 3) << 3;
          const key = ox + ',' + oy + ',' + oz;
          let leaf = leaves.get(key);
          if (!leaf) {
            leaf = {
              origin: [ox, oy, oz],
              mask: maskWords(LEAF_SIZE),
              data: new Float32Array(LEAF_SIZE * comps),
            };
            leaves.set(key, leaf);
          }
          const off = leafOffset(i, j, k);
          setBit(leaf.mask, off);
          const src = (rowBase + i) * comps;
          const dst = off * comps;
          for (let c = 0; c < comps; c++) leaf.data[dst + c] = values[src + c];
        }
      }
    }

    // Inactive voxels inside an active leaf stay at the background value. For a
    // fog volume that is the correct reading — an inactive voxel is empty space.

    // group leaves -> 16^3 internal nodes
    const int1s = new Map();
    for (const leaf of leaves.values()) {
      const [x, y, z] = leaf.origin;
      const ox = x & ~(INT1_SPAN - 1), oy = y & ~(INT1_SPAN - 1), oz = z & ~(INT1_SPAN - 1);
      const key = ox + ',' + oy + ',' + oz;
      let n = int1s.get(key);
      if (!n) { n = { origin: [ox, oy, oz], children: new Map() }; int1s.set(key, n); }
      n.children.set(int1Offset(x, y, z), leaf);
    }

    // group 16^3 -> 32^3 internal nodes
    const int2s = new Map();
    for (const n1 of int1s.values()) {
      const [x, y, z] = n1.origin;
      const ox = x & ~(INT2_SPAN - 1), oy = y & ~(INT2_SPAN - 1), oz = z & ~(INT2_SPAN - 1);
      const key = ox + ',' + oy + ',' + oz;
      let n = int2s.get(key);
      if (!n) { n = { origin: [ox, oy, oz], children: new Map() }; int2s.set(key, n); }
      n.children.set(int2Offset(x, y, z), n1);
    }

    return { int2s: [...int2s.values()], leafCount: leaves.size, voxelCount: countActive(active) };
  }

  function countActive(active) {
    let n = 0;
    for (let i = 0; i < active.length; i++) if (active[i]) n++;
    return n;
  }

  /* ------------------------------------------------------------------ */
  /* Serialisation                                                        */
  /* ------------------------------------------------------------------ */

  function writeMetaString(w, name, value) {
    w.str(name); w.str('string'); w.u32(value.length); w.ascii(value);
  }
  function writeMetaBool(w, name, value) {
    w.str(name); w.str('bool'); w.u32(1); w.u8(value ? 1 : 0);
  }
  function writeMetaInt64(w, name, value) {
    w.str(name); w.str('int64'); w.u32(8); w.i64(value);
  }

  /* io::writeCompressedValues always emits this leading byte, even when the grid
     declares no compression. NO_MASK_AND_ALL_VALS means "every value follows,
     uncompressed". Omitting it shifts the entire value block by one byte. */
  const NO_MASK_AND_ALL_VALS = 6;

  /** Internal node: child mask, value mask, then every slot's value, then children. */
  function writeInternal(w, node, size, log2, comps, background, isTop) {
    const childMask = maskWords(size);
    const valueMask = maskWords(size);
    for (const off of node.children.keys()) setBit(childMask, off);
    w.mask(childMask);
    w.mask(valueMask);
    w.u8(NO_MASK_AND_ALL_VALS);
    // Slot values: children contribute zero, everything else the background tile.
    for (let i = 0; i < size; i++) {
      const isChild = (childMask[i >> 6] & (1n << BigInt(i & 63))) !== 0n;
      for (let c = 0; c < comps; c++) w.f32(isChild ? 0 : background[c]);
    }
    const offsets = [...node.children.keys()].sort((a, b) => a - b);
    for (const off of offsets) {
      const child = node.children.get(off);
      if (isTop) writeInternal(w, child, INT1_SIZE, INT1_LOG2, comps, background, false);
      else w.mask(child.mask);            // leaf topology is just its value mask
    }
  }

  /** Second pass: leaf buffers, in the same traversal order as the topology. */
  function writeLeafBuffers(w, node, isTop, comps) {
    const offsets = [...node.children.keys()].sort((a, b) => a - b);
    for (const off of offsets) {
      const child = node.children.get(off);
      if (isTop) {
        writeLeafBuffers(w, child, false, comps);
      } else {
        // LeafNode::writeBuffers re-emits the value mask before the values —
        // it appears once in the topology phase and again here. Omitting it
        // shifts every subsequent leaf by 64 bytes.
        w.mask(child.mask);
        w.u8(NO_MASK_AND_ALL_VALS);
        for (let i = 0; i < LEAF_SIZE * comps; i++) w.f32(child.data[i]);
      }
    }
  }

  /**
   * grids: array of specs (see buildTree) — all share the transform.
   * opts: { voxelSize, upAxis: 'y'|'z' }
   */
  function write(grids, opts) {
    opts = opts || {};
    const vs = opts.voxelSize || 0.02;
    const w = new ByteWriter(1 << 22);

    /* ---- file header ---- */
    w.raw(new Uint8Array([0x20, 0x42, 0x44, 0x56, 0x00, 0x00, 0x00, 0x00]));  // magic
    w.u32(FILE_VERSION);
    w.u32(LIB_MAJOR);
    w.u32(LIB_MINOR);
    w.u8(1);                                     // has grid offsets
    w.ascii('00000000-0000-0000-0000-000000000000');   // 36-char UUID, no length prefix
    w.u32(0);                                    // file-level metadata count
    w.u32(grids.length);

    /* Row-major 4x4; OpenVDB applies row-vector * matrix, so translation is row 3.
       Z-up bakes a -90 deg X rotation so a Y-up simulation stands upright in Blender. */
    const m = opts.upAxis === 'z'
      ? [vs, 0, 0, 0,  0, 0, vs, 0,  0, -vs, 0, 0,  0, 0, 0, 1]
      : [vs, 0, 0, 0,  0, vs, 0, 0,  0, 0, vs, 0,  0, 0, 0, 1];

    for (const g of grids) {
      const comps = g.comps;
      const tree = buildTree(g);
      const background = comps === 3 ? [0, 0, 0] : [g.background || 0];

      w.str(g.name);
      w.str(comps === 3 ? 'Tree_vec3s_5_4_3' : 'Tree_float_5_4_3');
      w.u32(0);                                  // no instance parent

      // Grid offsets are patched once the sizes are known.
      const gridPosAt = w.len; w.u64(0);
      const blockPosAt = w.len; w.u64(0);
      const endPosAt = w.len; w.u64(0);
      w.patchU64(gridPosAt, w.len);

      w.u32(0);                                  // compression: NONE

      w.u32(4);                                  // grid metadata
      writeMetaString(w, 'class', g.gridClass || 'fog volume');
      writeMetaString(w, 'name', g.name);
      writeMetaBool(w, 'is_saved_as_half_float', false);
      writeMetaInt64(w, 'file_voxel_count', tree.voxelCount);

      // transform
      w.str('AffineMap');
      for (let i = 0; i < 16; i++) w.f64(m[i]);

      /* ---- tree topology ---- */
      w.u32(1);                                  // buffer count
      for (let c = 0; c < comps; c++) w.f32(background[c]);   // root background
      w.u32(0);                                  // root tile count
      w.u32(tree.int2s.length);                  // root child count
      for (const n2 of tree.int2s) {
        w.i32(n2.origin[0]); w.i32(n2.origin[1]); w.i32(n2.origin[2]);
        writeInternal(w, n2, INT2_SIZE, INT2_LOG2, comps, background, true);
      }

      w.patchU64(blockPosAt, w.len);

      /* ---- leaf buffers ---- */
      for (const n2 of tree.int2s) writeLeafBuffers(w, n2, true, comps);

      w.patchU64(endPosAt, w.len);
    }

    return w.result();
  }

  return { write, buildTree, ByteWriter, LEAF_DIM };
});
