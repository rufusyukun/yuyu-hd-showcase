// 全 11 角色 HD 精灵 + VS/OP 过场 96x96 高清半身大头像 + 高清柔和脚底阴影 联合渲染引擎
// 支持【富坚漫画水彩版 (manga)】与【1993 动画复刻版 (anime)】双画风热切换！

const CHAR_MAP_PTRS = [
  0x0BBA4A, // 0 幻海
  0x0BE93A, // 1 藏马
  0x0C0EDA, // 2 桑原
  0x0C3ECA, // 3 幽助
  0x0C69DA, // 4 飞影
  0x0C97AA, // 5 仙水
  0x0CBDBA, // 6 阵
  0x0CE98A, // 7 树
  0x0D104A, // 8 户愚吕兄
  0x0D36BA, // 9 酎
  0x0D643A, // 10 户愚吕弟
];
const CHAR_BANKS = [
  0x0E0000, 0x100000, 0x120000, 0x140000, 0x160000,
  0x180000, 0x1A0000, 0x1C0000, 0x1E0000, 0x200000, 0x220000
];
const BUST_ROM_BASE = 0x261800;
const BUST_ROM_STRIDE = 0x1800;
const BUST_DATA_LEN = 0x1200; // 3x3 grid of 32x32 4bpp tiles = 96x96 bust!
const SHADOW_TILE_BASE = 0x1A0; // Native MD 24x16 half-oval shadow tile (paired left+right = 48x16!)
const MIRROR_HUE_SHIFTS = ['', 'hue-rotate(120deg) saturate(1.1)', 'hue-rotate(240deg) saturate(1.1)', 'hue-rotate(55deg) saturate(1.15)'];

function makeStyleBucket(root, ver) {
  return {
    root,
    ver,
    charManifests: new Array(11).fill(null),
    charLoadPromises: new Array(11).fill(null),
    charHdImages: Array.from({ length: 11 }, () => new Map()),
    bustImages: new Map(), // cid -> HTMLImageElement
    loadedChars: 0,
    totalLoadedFrames: 0,
  };
}

export class AllCharsHDRenderer {
  constructor() {
    this.roster = null;
    this.charFramesMeta = new Array(11).fill(null);
    this.styles = {
      manga: makeStyleBucket('./assets/hd_manga/chars', 'manga_v7'),
      anime: makeStyleBucket('./assets/hd/chars', '2k_v3'),
    };
    this.styleMode = 'manga';
    this.mazokuYusuke = false;
    this.mazokuPack = {
      root: './assets/hd_manga/chars/mazoku_yusuke',
      ver: 'mazoku_v3',
      manifest: null,
      images: new Map(),
      loadPromise: null,
      bustImg: null,
    };
    this.enabled = true;
    this.bustsEnabled = true;
    this.showDebug = false;
    this.totalPlayableFrames = 1148;
    this._maskDirty = false;
    this.bustBlockHashMap = new Map();  // 512-byte 32x32 VRAM block FNV hash -> cid (for SAT busts on savestates)
    this.bustTile32HashMap = new Map(); // 32-byte 8x8 VRAM tile FNV hash -> cid (for Plane A 2v2 busts on savestates)
    // Anti-flicker temporal persistence caches (eliminates 30Hz MD shadow blinking, 30Hz invincibility strobing, and 1-frame VRAM hide lag!)
    this._shadowPersist = [];       // [{ cx, cy, rx, ry, ttl }]
    this._vramHideGrace = new Map(); // vramBase -> { cnt, ttl }
    this._lastFighterDraw = new Map(); // slotKey -> { img, info, anchor, mirrorCopyIdx, ttl }
    this.lastStats = {
      activeFighters: [],
      hdHits: 0,
      bustHits: 0,
      isVsLayout: false,
    };
  }

  // Pre-hash all 11 characters' 96x96 bust 32x32 sub-blocks AND 8x8 tiles directly from ROM
  // so 1v1 (SAT) and 2v2 (SAT + Plane A) HD Busts work 100% even after loadState()!
  buildBustTileLookup(romBytes) {
    this.bustBlockHashMap.clear();
    this.bustTile32HashMap.clear();
    if (!romBytes || romBytes.length < BUST_ROM_BASE + 11 * BUST_ROM_STRIDE) return;
    const collision32 = new Set();
    for (let cid = 0; cid < 11; cid++) {
      const base = BUST_ROM_BASE + cid * BUST_ROM_STRIDE;
      for (let blk = 0; blk < 9; blk++) {
        const off = base + blk * 512;
        let h = 2166136261 >>> 0;
        let nonZero = 0;
        for (let i = 0; i < 512; i += 4) {
          const v = (romBytes[off + i] << 24) | (romBytes[off + i + 1] << 16) | (romBytes[off + i + 2] << 8) | romBytes[off + i + 3];
          if (v !== 0) nonZero++;
          h ^= v;
          h = Math.imul(h, 16777619) >>> 0;
        }
        if (nonZero >= 12) {
          this.bustBlockHashMap.set(h, cid);
        }
      }
      for (let t = 0; t < 144; t++) {
        const off = base + t * 32;
        let h = 2166136261 >>> 0;
        let nonZero = 0;
        for (let i = 0; i < 32; i += 4) {
          const v = (romBytes[off + i] << 24) | (romBytes[off + i + 1] << 16) | (romBytes[off + i + 2] << 8) | romBytes[off + i + 3];
          if (v !== 0) nonZero++;
          h ^= v;
          h = Math.imul(h, 16777619) >>> 0;
        }
        if (nonZero >= 4) {
          if (this.bustTile32HashMap.has(h) && this.bustTile32HashMap.get(h) !== cid) {
            collision32.add(h);
          } else {
            this.bustTile32HashMap.set(h, cid);
          }
        }
      }
    }
    for (const h of collision32) this.bustTile32HashMap.delete(h);
  }

  _hashVram32(heapU8, vramPtr, tile) {
    const off = vramPtr + tile * 32;
    let h = 2166136261 >>> 0;
    let nonZero = 0;
    for (let i = 0; i < 32; i += 4) {
      const v = (heapU8[off + i + 1] << 24) | (heapU8[off + i] << 16) | (heapU8[off + i + 3] << 8) | heapU8[off + i + 2];
      if (v !== 0) nonZero++;
      h ^= v;
      h = Math.imul(h, 16777619) >>> 0;
    }
    return nonZero >= 4 ? h : 0;
  }

  _hashVram512(heapU8, vramPtr, tile) {
    const off = vramPtr + tile * 32;
    let h = 2166136261 >>> 0;
    let nonZero = 0;
    for (let i = 0; i < 512; i += 4) {
      // Note: Genesis Plus GX stores VRAM byteswapped on 16-bit words vs big-endian ROM: swap each 16-bit pair!
      const v = (heapU8[off + i + 1] << 24) | (heapU8[off + i] << 16) | (heapU8[off + i + 3] << 8) | heapU8[off + i + 2];
      if (v !== 0) nonZero++;
      h ^= v;
      h = Math.imul(h, 16777619) >>> 0;
    }
    return nonZero >= 12 ? h : 0;
  }

  get activeBucket() {
    const b = this.styles[this.styleMode];
    if (b && b.loadedChars > 0) return b;
    if (this.styles.manga.loadedChars > 0) return this.styles.manga;
    return this.styles.anime;
  }

  // Clear all temporal anti-flicker caches cleanly on loadState / reset / scene switch
  resetTemporalState() {
    this._shadowPersist = [];
    this._vramHideGrace.clear();
    this._lastFighterDraw.clear();
  }

  get loadedChars() {
    return this.activeBucket.loadedChars;
  }

  get totalLoadedFrames() {
    return this.activeBucket.totalLoadedFrames;
  }

  setStyle(mode) {
    if (mode === 'manga' || mode === 'anime') {
      this.styleMode = mode;
      this._maskDirty = true;
    }
  }

  async loadAssets() {
    const rResp = await fetch('./assets/raw/chars/roster.json?v=manga_v2');
    this.roster = await rResp.json();
    this.totalPlayableFrames = this.roster.total_playable || 1148;

    const tasks = this.roster.characters.map(async (c) => {
      const cid = c.char_id;
      const fResp = await fetch(`./assets/raw/chars/${c.slug}/frames.json?v=manga_v2`);
      if (fResp.ok) {
        this.charFramesMeta[cid] = await fResp.json();
      }
      await Promise.all([
        this._scanStyleManifest('manga', cid, c.slug),
        Promise.resolve(),
        this._loadImg(`./assets/hd_manga/busts/${c.slug}.webp?v=yt_port_v2`)
          .then((img) => { this.styles.manga.bustImages.set(cid, img); })
          .catch(() => {}),
        Promise.resolve(),
      ]);
    });

    await Promise.all(tasks);
    // Preload core battle fighters + kick off quiet background preload of all 11 fighters so Character Select has 0 pop-in!
    await Promise.all([
      this.ensureCharLoaded(3, this.styleMode),
      this.ensureCharLoaded(1, this.styleMode),
      this.ensureCharLoaded(10, this.styleMode),
    ]);
    setTimeout(() => {
      for (let cid = 0; cid < 11; cid++) this.ensureCharLoaded(cid, this.styleMode);
    }, 150);
    // Quietly register Mazoku Yusuke alternate awakened form manifest & bust!
    this._loadMazokuManifest();
    return { loadedChars: this.loadedChars, totalLoadedFrames: this.totalLoadedFrames };
  }

  async _loadMazokuManifest() {
    try {
      const mResp = await fetch(`${this.mazokuPack.root}/manifest.json?v=${this.mazokuPack.ver}`);
      if (mResp.ok) this.mazokuPack.manifest = await mResp.json();
    } catch {}
    this._loadImg(`./assets/hd_manga/busts/mazoku_yusuke.webp?v=${this.mazokuPack.ver}`)
      .then((img) => { this.mazokuPack.bustImg = img; })
      .catch(() => {});
  }

  ensureMazokuLoaded() {
    if (this.mazokuPack.loadPromise) return this.mazokuPack.loadPromise;
    const run = async () => {
      if (!this.mazokuPack.manifest) await this._loadMazokuManifest();
      const man = this.mazokuPack.manifest;
      if (!man) return;
      const entries = Object.entries(man.frames || {});
      await Promise.all(entries.map(([fidStr, info]) => {
        const fid = Number(fidStr);
        return this._loadImg(`${this.mazokuPack.root}/${info.file}?v=${this.mazokuPack.ver}`).then((img) => {
          this.mazokuPack.images.set(fid, { img, info });
        }).catch(() => {});
      }));
      this._maskDirty = true;
    };
    this.mazokuPack.loadPromise = run();
    return this.mazokuPack.loadPromise;
  }

  setMazokuYusuke(enabled) {
    this.mazokuYusuke = !!enabled;
    if (this.mazokuYusuke) this.ensureMazokuLoaded();
    this._maskDirty = true;
  }

  async _scanStyleManifest(styleKey, cid, slug) {
    const bucket = this.styles[styleKey];
    const hdBase = `${bucket.root}/${slug}`;
    const mResp = await fetch(`${hdBase}/manifest.json?v=${bucket.ver}`).catch(() => null);
    if (mResp && mResp.ok) {
      const m = await mResp.json();
      const cnt = Object.keys(m.frames || {}).length;
      if (cnt > 0) {
        bucket.charManifests[cid] = { hdBase, manifest: m };
        bucket.loadedChars++;
        bucket.totalLoadedFrames += cnt;
      }
    }
  }

  ensureCharLoaded(cid, styleKey = this.styleMode) {
    const bucket = this.styles[styleKey] || this.activeBucket;
    if (bucket.charLoadPromises[cid]) return bucket.charLoadPromises[cid];
    const entry = bucket.charManifests[cid];
    if (!entry) return Promise.resolve();
    const { hdBase, manifest } = entry;
    const imgMap = bucket.charHdImages[cid];
    const entries = Object.entries(manifest.frames || {});
    bucket.charLoadPromises[cid] = Promise.all(entries.map(([fidStr, info]) => {
      const fid = Number(fidStr);
      return this._loadImg(`${hdBase}/${info.file}?v=${bucket.ver}`).then((img) => {
        imgMap.set(fid, { img, info });
      }).catch(() => {});
    })).then(() => {
      this._maskDirty = true;
    });
    return bucket.charLoadPromises[cid];
  }

  _loadImg(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = url;
    });
  }

  _getCharHdMap(cid) {
    if (cid === 3 && this.mazokuYusuke && this.styleMode === 'manga' && this.mazokuPack.images.size > 0) {
      return { bucket: this.styles.manga, map: this.mazokuPack.images, styleKey: 'manga' };
    }
    const pref = this.styles[this.styleMode];
    if (pref && pref.charManifests[cid]) return { bucket: pref, map: pref.charHdImages[cid], styleKey: this.styleMode };
    if (this.styles.manga.charManifests[cid]) return { bucket: this.styles.manga, map: this.styles.manga.charHdImages[cid], styleKey: 'manga' };
    return { bucket: this.styles.anime, map: this.styles.anime.charHdImages[cid], styleKey: 'anime' };
  }

  syncVdpHideMask(mod) {
    for (let cid = 0; cid < 11; cid++) {
      const ptr = mod._gpgx_get_hd_hide_char_ptr(cid);
      const mask = mod.HEAPU8.subarray(ptr, ptr + 4096);
      mask.fill(0);

      if (!this.enabled) continue;
      const meta = this.charFramesMeta[cid];
      const { map: hdMap } = this._getCharHdMap(cid);
      if (!meta || hdMap.size === 0) continue;

      const unloadedTiles = new Set();
      for (const fr of meta.frames) {
        if (!fr.playable) continue;
        if (!hdMap.has(fr.frame)) {
          for (const ch of fr.dma_chunks) {
            for (let k = 0; k < ch.count; k++) unloadedTiles.add(ch.start_tile + k);
          }
        }
      }
      for (const fid of hdMap.keys()) {
        const fr = meta.frames[fid];
        if (!fr) continue;
        for (const ch of fr.dma_chunks) {
          for (let k = 0; k < ch.count; k++) {
            const t = ch.start_tile + k;
            if (t < 4096 && !unloadedTiles.has(t)) mask[t] = 1;
          }
        }
      }
    }
    mod._gpgx_set_hd_hide_enabled((this.enabled || this.bustsEnabled) && this.totalLoadedFrames > 0 ? 1 : 0);
  }

  scanFighters(mod) {
    const wramPtr = mod._gpgx_get_work_ram_ptr();
    const r16 = (off) => mod.HEAPU16[(wramPtr + off) >> 1];
    const r32 = (off) => (((r16(off) << 16) | r16(off + 2)) >>> 0);

    const instances = [];
    for (let base = 0x8000; base < 0xA400; base += 0x40) {
      const mptr = r32(base + 0x1C);
      const cid = CHAR_MAP_PTRS.indexOf(mptr);
      if (cid === -1) continue;
      if (r32(base + 0x20) !== CHAR_BANKS[cid]) continue;

      const meta = this.charFramesMeta[cid];
      const frameIdx = r16(base + 0x3C) >> 1;
      if (!meta || frameIdx < 0 || frameIdx >= meta.frames.length) continue;

      const tileAttr = r16(base + 0x24);
      instances.push({
        base,
        cid,
        slug: meta.slug,
        cnName: meta.cn_name,
        vramBase: tileAttr & 0x7FF,
        pal: (tileAttr >> 13) & 3,
        frameIdx,
        hp: r16(base + 0x78),
        hpDisplay: r16(base + 0xB8),
        spirit: r16(base + 0x7A),
        spiritDisplay: r16(base + 0xBC),
        isCpu: r16(base + 0x60) !== 0,
        isBattleSlot: (base === 0x8400 || base === 0x8800 || base === 0x8C00 || base === 0x9000 || base === 0x9400 || base === 0x9800),
        sprites: [],
      });
    }
    return instances;
  }

  // Cluster spatially-connected SAT bust tiles (works for BOTH centered OP busts straddling x=160 AND twin VS busts!)
  _clusterBustTiles(tilesByCid) {
    const groups = [];
    for (const [cid, list] of tilesByCid.entries()) {
      const visited = new Uint8Array(list.length);
      for (let i = 0; i < list.length; i++) {
        if (visited[i]) continue;
        visited[i] = 1;
        const queue = [list[i]];
        const members = [];
        while (queue.length > 0) {
          const cur = queue.pop();
          members.push(cur);
          for (let j = 0; j < list.length; j++) {
            if (visited[j]) continue;
            const o = list[j];
            if (Math.abs(cur.cx - o.cx) <= 68 && Math.abs(cur.cy - o.cy) <= 68) {
              visited[j] = 1;
              queue.push(o);
            }
          }
        }
        let minX = 9999, minY = 9999, maxX = -9999, maxY = -9999;
        let hflipVotes = 0;
        const vramTiles = [];
        for (const m of members) {
          if (m.x < minX) minX = m.x;
          if (m.y < minY) minY = m.y;
          if (m.x + m.w > maxX) maxX = m.x + m.w;
          if (m.y + m.h > maxY) maxY = m.y + m.h;
          if (m.hflip) hflipVotes++;
          for (const t of m.vramTiles) vramTiles.push(t);
        }
        groups.push({
          cid,
          minX, minY, maxX, maxY,
          pal: members[0].pal,
          hflipVotes,
          count: members.length,
          vramTiles,
          centerX: (minX + maxX) * 0.5,
        });
      }
    }
    return groups;
  }

  renderOverlay(mod, ctx, instances, scaleX, scaleY, hdStageActive = false) {
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    this.lastStats.activeFighters = [];
    this.lastStats.hdHits = 0;
    this.lastStats.bustHits = 0;
    this.lastStats.isVsLayout = false;

    if (this._maskDirty) {
      this._maskDirty = false;
      this.syncVdpHideMask(mod);
    }

    const vramHidePtr = mod._gpgx_get_hd_hide_vram_ptr();
    const vramHideMask = mod.HEAPU8.subarray(vramHidePtr, vramHidePtr + 2048);
    vramHideMask.fill(0);

    for (const inst of instances) {
      const { bucket, styleKey } = this._getCharHdMap(inst.cid);
      if (bucket.charManifests[inst.cid] && !bucket.charLoadPromises[inst.cid]) {
        this.ensureCharLoaded(inst.cid, styleKey);
      }
    }

    if (this.enabled) {
      // 1. Unconditionally hide native MD shadow tiles (0x1A0..0x1A5) whenever fighters are on screen
      //    so 30Hz MD shadow blinking NEVER flashes jagged black pixels on base-canvas!
      if (instances.length > 0) {
        for (let t = 0; t < 6; t++) vramHideMask[SHADOW_TILE_BASE + t] = 1;
      }

      // 2. Proactively hide low-priority stage-background prop sprites (0x5D0..0x5FF: Forest tree-top blocks & Arena camera flashes!)
      //    when our 2K HD Stage is active, so zero green/white pixel blocks ever leak on frame 1!
      if (hdStageActive) {
        for (let t = 0x5D0; t <= 0x5FF; t++) vramHideMask[t] = 1;
      }

      // 3. Full-slot VRAM hiding + 3-frame grace window for every active fighter:
      //    Eliminates 1-frame raw-pixel ghost flashes whenever a fighter changes animation frames (larger num_tiles) or blinks at 30Hz!
      const sortedBases = [...instances]
        .filter(i => i.vramBase >= 0x1B0 && i.vramBase < 0x5D0)
        .sort((a, b) => a.vramBase - b.vramBase);
      for (let i = 0; i < sortedBases.length; i++) {
        const inst = sortedBases[i];
        const { map: hdMap } = this._getCharHdMap(inst.cid);
        if (hdMap.size > 0) {
          const fr = this.charFramesMeta[inst.cid]?.frames[inst.frameIdx];
          const nextBase = (i + 1 < sortedBases.length) ? sortedBases[i + 1].vramBase : 0x5D0;
          const maxSafe = Math.max(fr?.num_tiles || 48, Math.min(84, Math.max(0, nextBase - inst.vramBase)));
          this._vramHideGrace.set(inst.vramBase, { cnt: maxSafe, ttl: 3 });
        }
      }
      for (const [base, entry] of this._vramHideGrace.entries()) {
        for (let k = 0; k < entry.cnt && base + k < 0x5D0; k++) {
          vramHideMask[base + k] = 1;
        }
        entry.ttl--;
        if (entry.ttl <= 0) this._vramHideGrace.delete(base);
      }
    } else {
      this._vramHideGrace.clear();
    }

    const satPtr = mod._gpgx_get_sat_ptr();
    const vramPtr = mod._gpgx_get_vram_ptr();
    const cramPtr = mod._gpgx_get_cram_ptr();
    const satb = mod._gpgx_get_satb();
    const romMapPtr = mod._gpgx_get_vram_rom_map_ptr();

    const bustTilesByCid = new Map();
    const shadowHalves = [];

    let link = 0;
    for (let guard = 0; guard < 80; guard++) {
      const yw = mod.HEAPU16[(satPtr >> 1) + link];
      const sl = mod.HEAPU16[(satPtr >> 1) + link + 1];
      const attr = mod.HEAPU16[((vramPtr + satb) >> 1) + link + 2];
      const xw = mod.HEAPU16[((vramPtr + satb) >> 1) + link + 3];
      const tile = attr & 0x7FF;
      const sx = (xw & 0x1FF) - 128;
      const sy = (yw & 0x1FF) - 128;

      if ((xw & 0x1FF) !== 0) {
        const szb = (sl >> 8) & 0xF;
        const sw = (((szb >> 2) & 3) + 1) * 8;
        const sh = ((szb & 3) + 1) * 8;
        const raddr = mod.HEAPU32[(romMapPtr >> 2) + tile];

        // Check 1: Native Ground Shadow Oval (tile 0x1A0, 24x16 paired halves!)
        if (this.enabled && instances.length > 0 && tile === SHADOW_TILE_BASE && sw === 24 && sh === 16) {
          shadowHalves.push({ x: sx, y: sy, w: sw, h: sh, used: false });
          for (let t = 0; t < 6; t++) vramHideMask[SHADOW_TILE_BASE + t] = 1;
        }

        // Check 1b: Stage-background low-priority (prio=0) prop sprites (0x5D0..0x5FF: Forest tree canopies & Arena camera flashes!)
        if (this.enabled && tile >= 0x5D0 && tile <= 0x5FF && ((attr >> 15) & 1) === 0) {
          const nTiles = (sw >> 3) * (sh >> 3);
          for (let t = 0; t < nTiles && tile + t < 2048; t++) vramHideMask[tile + t] = 1;
        }

        // Check 2: VS / OP 96x96 Bust Portraits (ROM DMA map OR direct VRAM 512-byte hash fallback for savestates!)
        let bustCid = -1;
        if (this.bustsEnabled) {
          if (raddr >= BUST_ROM_BASE && raddr < BUST_ROM_BASE + 11 * BUST_ROM_STRIDE) {
            const rel = raddr - BUST_ROM_BASE;
            if ((rel % BUST_ROM_STRIDE) < BUST_DATA_LEN) {
              bustCid = Math.floor(rel / BUST_ROM_STRIDE);
            }
          } else if (sw === 32 && sh === 32 && this.bustBlockHashMap.size > 0 && tile + 16 <= 2048) {
            const bh = this._hashVram512(mod.HEAPU8, vramPtr, tile);
            if (bh && this.bustBlockHashMap.has(bh)) {
              bustCid = this.bustBlockHashMap.get(bh);
            }
          }
        }
        if (bustCid >= 0) {
          const cid = bustCid;
          const vramTiles = [];
          const nTiles = (sw >> 3) * (sh >> 3);
          for (let t = 0; t < nTiles; t++) {
            if (tile + t < 2048) vramTiles.push(tile + t);
          }
          if (!bustTilesByCid.has(cid)) bustTilesByCid.set(cid, []);
          bustTilesByCid.get(cid).push({
            x: sx, y: sy, w: sw, h: sh,
            cx: sx + sw * 0.5, cy: sy + sh * 0.5,
            pal: (attr >> 13) & 3,
            hflip: (attr >> 11) & 1,
            vramTiles,
          });
        }

        // Check 3: Active fighter character sprites
        for (const inst of instances) {
          const fr = this.charFramesMeta[inst.cid].frames[inst.frameIdx];
          const bank = CHAR_BANKS[inst.cid];
          const isCharRom = (raddr >= bank && raddr < bank + 0x20000);
          const inSlot = (tile >= inst.vramBase && tile < inst.vramBase + Math.max(fr.num_tiles, 40));
          if (inSlot && (isCharRom || raddr === 0)) {
            inst.sprites.push({
              x: sx, y: sy, w: sw, h: sh,
              tile,
              pal: (attr >> 13) & 3,
              hflip: (attr >> 11) & 1,
              vflip: (attr >> 12) & 1,
              satOrder: guard,
            });
            break;
          }
        }
      }

      link = (sl & 0x7F) << 2;
      if (link === 0 || link >= 80 * 4) break;
    }

    // Pass 1 (UNDERNEATH fighters): Zero-Flicker 60fps HD Contact Shadows!
    // Bridges Sega Mega Drive's 30Hz (alternating ON/OFF every frame) shadow sprite blinking seamlessly!
    if (!this.enabled || instances.length === 0) {
      this._shadowPersist.length = 0;
    } else {
      // Decay existing persisted shadows by 1 frame
      for (const s of this._shadowPersist) s.ttl--;

      if (shadowHalves.length > 0) {
        const freshOvals = [];
        for (let i = 0; i < shadowHalves.length; i++) {
          const a = shadowHalves[i];
          if (a.used) continue;
          a.used = true;
          let minX = a.x, maxX = a.x + a.w, sy = a.y, sh = a.h;
          for (let j = i + 1; j < shadowHalves.length; j++) {
            const b = shadowHalves[j];
            if (!b.used && Math.abs(b.y - a.y) <= 2 && Math.abs(b.x - a.x) <= 32) {
              b.used = true;
              minX = Math.min(minX, b.x);
              maxX = Math.max(maxX, b.x + b.w);
              break;
            }
          }
          freshOvals.push({
            cx: (minX + maxX) * 0.5,
            cy: sy + sh * 0.52,
            rx: Math.max(16, (maxX - minX) * 0.52),
            ry: Math.max(6, sh * 0.44),
          });
        }
        // Match fresh ovals to persisted shadows (or add new), resetting TTL=3 to cleanly span any 1-frame 30Hz off-cycle!
        const matched = new Set();
        for (const ov of freshOvals) {
          let bestIdx = -1, bestDist = 48;
          for (let k = 0; k < this._shadowPersist.length; k++) {
            if (matched.has(k)) continue;
            const p = this._shadowPersist[k];
            const d = Math.hypot(p.cx - ov.cx, (p.cy - ov.cy) * 2);
            if (d < bestDist) { bestDist = d; bestIdx = k; }
          }
          if (bestIdx >= 0) {
            matched.add(bestIdx);
            const p = this._shadowPersist[bestIdx];
            p.cx = ov.cx * 0.85 + p.cx * 0.15;
            p.cy = ov.cy * 0.85 + p.cy * 0.15;
            p.rx = ov.rx * 0.85 + p.rx * 0.15;
            p.ry = ov.ry * 0.85 + p.ry * 0.15;
            p.ttl = 3;
          } else {
            this._shadowPersist.push({ ...ov, ttl: 3 });
          }
        }
      }

      // Remove expired shadows & render all active shadows rock-solid at 60fps!
      this._shadowPersist = this._shadowPersist.filter(s => s.ttl > 0);
      for (const s of this._shadowPersist) {
        const cx = s.cx * scaleX;
        const cy = s.cy * scaleY;
        const rx = s.rx * scaleX;
        const ry = s.ry * scaleY;
        const fade = s.ttl >= 2 ? 1.0 : 0.45;
        ctx.save();
        ctx.globalAlpha = fade;
        ctx.translate(cx, cy);
        ctx.scale(1, ry / rx);
        const grad = ctx.createRadialGradient(0, 0, rx * 0.1, 0, 0, rx);
        grad.addColorStop(0, 'rgba(8, 12, 22, 0.44)');
        grad.addColorStop(0.62, 'rgba(8, 12, 22, 0.22)');
        grad.addColorStop(1, 'rgba(8, 12, 22, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // Pass 2: Draw HD Fighters (back-to-front by VDP SAT hardware priority order)
    // Includes 30Hz invincibility-blink smoothing: when a battle fighter temporarily drops SAT sprites for 1-2 frames,
    // render them smoothly at 56% translucency instead of harsh 100%->0%->100% CRT strobing!
    if (instances.length === 0) {
      this._lastFighterDraw.clear();
    } else {
      const seenCidCount = new Map();
      const activeKeys = new Set();
      for (const inst of instances) {
        const c = seenCidCount.get(inst.cid) || 0;
        inst.mirrorCopyIdx = c;
        seenCidCount.set(inst.cid, c + 1);
        activeKeys.add(inst.base);
      }
      for (const k of this._lastFighterDraw.keys()) {
        if (!activeKeys.has(k)) this._lastFighterDraw.delete(k);
      }

      const sorted = [...instances].sort((a, b) => {
        const oa = a.sprites.length ? a.sprites[0].satOrder : 999;
        const ob = b.sprites.length ? b.sprites[0].satOrder : 999;
        return ob - oa;
      });

      for (const inst of sorted) {
        const slotKey = inst.base;
        if (inst.sprites.length === 0) {
          // Smooth 30Hz invincibility/wakeup blink handling!
          const cached = this._lastFighterDraw.get(slotKey);
          if (this.enabled && cached && cached.ttl > 0) {
            cached.ttl--;
            this._drawFighterImg(ctx, cached.img, cached.info, cached.anchor, cached.filter, scaleX, scaleY, 0.56);
            this.lastStats.hdHits++;
          }
          continue;
        }
        const fr = this.charFramesMeta[inst.cid].frames[inst.frameIdx];
        const anchor = this._solveFrameAnchor(inst, fr);
        if (!anchor) continue;

        const { map: hdMap } = this._getCharHdMap(inst.cid);
        const hdEntry = hdMap.get(inst.frameIdx);
        const hasHD = !!hdEntry;
        const dispName = (inst.cid === 3 && this.mazokuYusuke && this.styleMode === 'manga') ? '魔人幽助' : inst.cnName;
        this.lastStats.activeFighters.push(`${dispName}#${inst.frameIdx}${(this.enabled && hasHD) ? '(HD)' : '(原版)'}`);

        if (this.enabled && hasHD) {
          this.lastStats.hdHits++;
          const { img, info } = hdEntry;
          const fx = this._detectCramEffect(mod, cramPtr, inst.sprites[0].pal, inst.mirrorCopyIdx);
          this._drawFighterImg(ctx, img, info, anchor, fx.filter, scaleX, scaleY, 1.0);
          this._lastFighterDraw.set(slotKey, { img, info, anchor, filter: fx.filter, ttl: 2 });
        }

        if (this.showDebug) {
          const minX = Math.min(...inst.sprites.map(s => s.x));
          const minY = Math.min(...inst.sprites.map(s => s.y));
          const maxX = Math.max(...inst.sprites.map(s => s.x + s.w));
          const maxY = Math.max(...inst.sprites.map(s => s.y + s.h));
          ctx.save();
          ctx.strokeStyle = hasHD ? '#38e59b' : '#ffaa00';
          ctx.lineWidth = 2;
          ctx.strokeRect(minX * scaleX, minY * scaleY, (maxX - minX) * scaleX, (maxY - minY) * scaleY);
          ctx.fillStyle = 'rgba(0,0,0,0.75)';
          ctx.fillRect(minX * scaleX, minY * scaleY - 22, 165, 20);
          ctx.fillStyle = hasHD ? '#38e59b' : '#ffaa00';
          ctx.font = 'bold 12px monospace';
          ctx.fillText(`${inst.cnName} F#${inst.frameIdx} ${anchor.hflip ? 'L' : 'R'} ${hasHD ? 'HD' : 'RAW'}`, minX * scaleX + 4, minY * scaleY - 8);
          ctx.restore();
        }
      }
    }

    // Pass 3 (ABOVE fighters): Render clustered VS / OP / 2v2 Team HD Bust Portraits!
    // In 2v2 Team VS screens, Treasure puts 2 busts on SAT sprites AND the other 2 teammates on Plane A nametable (ntab)!
    // Scan BOTH SAT busts AND Plane A (ntab) busts so ALL 4 teammates ALWAYS render in crisp 2K HD!
    if (this.bustsEnabled) {
      const bustGroups = bustTilesByCid.size > 0 ? this._clusterBustTiles(bustTilesByCid) : [];

      // Also scan Plane A (ntab) for teammate #2 and #4 busts on 2v2 / 3P / 4P VS screens!
      if (instances.length === 0) {
        const ntab = mod._gpgx_get_ntab();
        const paBuckets = { L: new Map(), R: new Map() };
        for (let ty = 4; ty <= 19; ty++) {
          for (let tx = 0; tx < 40; tx++) {
            const e = mod.HEAPU16[(vramPtr + ntab + (ty * 64 + tx) * 2) >> 1];
            const t = e & 0x7FF;
            if (t === 0) continue;
            const ra = mod.HEAPU32[(romMapPtr >> 2) + t];
            let cid = -1;
            if (ra >= BUST_ROM_BASE && ra < BUST_ROM_BASE + 11 * BUST_ROM_STRIDE) {
              if (((ra - BUST_ROM_BASE) % BUST_ROM_STRIDE) < BUST_DATA_LEN) {
                cid = Math.floor((ra - BUST_ROM_BASE) / BUST_ROM_STRIDE);
              }
            } else if (this.bustTile32HashMap.size > 0) {
              const h32 = this._hashVram32(mod.HEAPU8, vramPtr, t);
              if (h32 && this.bustTile32HashMap.has(h32)) cid = this.bustTile32HashMap.get(h32);
            }
            if (cid < 0) continue;
            const side = tx < 20 ? 'L' : 'R';
            const bmap = paBuckets[side];
            if (!bmap.has(cid)) {
              bmap.set(cid, {
                cid, count: 0, minX: 999, minY: 999, maxX: -999, maxY: -999,
                pal: (e >> 13) & 3, hflipVotes: 0, vramTiles: [], isPlaneA: true,
              });
            }
            const g = bmap.get(cid);
            g.count++;
            g.minX = Math.min(g.minX, tx * 8);
            g.minY = Math.min(g.minY, ty * 8);
            g.maxX = Math.max(g.maxX, (tx + 1) * 8);
            g.maxY = Math.max(g.maxY, (ty + 1) * 8);
            if ((e >> 11) & 1) g.hflipVotes++;
          }
        }
        for (const side of ['L', 'R']) {
          let best = null;
          for (const g of paBuckets[side].values()) {
            if (g.count >= 16 && (!best || g.count > best.count)) best = g;
          }
          if (best) {
            best.centerX = (best.minX + best.maxX) * 0.5;
            bustGroups.push(best);
          }
        }
      }

      const validGroups = bustGroups.filter(g => g.isPlaneA ? g.count >= 16 : g.count >= 3);
      const bustBucket = this.styles[this.styleMode] || this.styles.manga;

      // Detect genuine VS screen layout strictly: busts on BOTH left (<130) & right (>175) inside the VS vertical band (y=44..152)!
      // Prevents 2v2 Victory screens (where winners sit together / higher up with dialogue text below) from mis-triggering the VS screen!
      const hasLeftVs = validGroups.some(g => g.centerX < 130 && g.minY >= 40 && g.maxY <= 156);
      const hasRightVs = validGroups.some(g => g.centerX > 175 && g.minY >= 40 && g.maxY <= 156);
      this.lastStats.isVsLayout = (instances.length === 0) && hasLeftVs && hasRightVs;

      // In 2v2 / 3P / 4P VS screens (3~4 busts!), arrange Left Team & Right Team into clean non-overlapping framed cards
      // directly above their names so ZERO portraits clip off-screen or cover their teammate's face!
      const isMultiBust = validGroups.length >= 3;
      const leftTeam = validGroups.filter(g => g.centerX < 160).sort((a, b) => a.centerX - b.centerX);
      const rightTeam = validGroups.filter(g => g.centerX >= 160).sort((a, b) => a.centerX - b.centerX);

      const drawList = [];
      if (isMultiBust) {
        const placeTeam = (team, xStarts, isRight) => {
          team.forEach((grp, idx) => {
            const x0 = team.length === 1 ? (isRight ? 208 : 16) : xStarts[idx % xStarts.length];
            const w0 = team.length === 1 ? 96 : 68;
            const y0 = team.length === 1 ? 48 : 38;
            const h0 = team.length === 1 ? 96 : 86;
            drawList.push({ grp, bx: x0 * scaleX, by: y0 * scaleY, bw: w0 * scaleX, bh: h0 * scaleY, isRight, isCenter: false });
          });
        };
        placeTeam(leftTeam, [4, 74], false);
        placeTeam(rightTeam, [178, 248], true);
      } else {
        for (const grp of validGroups) {
          drawList.push({
            grp,
            bx: grp.minX * scaleX,
            by: grp.minY * scaleY,
            bw: (grp.maxX - grp.minX) * scaleX,
            bh: (grp.maxY - grp.minY) * scaleY,
            isRight: grp.centerX > 185,
            isCenter: grp.centerX >= 135 && grp.centerX <= 185,
          });
        }
      }

      for (const item of drawList) {
        const { grp, bx, by, bw, bh, isRight, isCenter } = item;
        const bustImg = (grp.cid === 3 && this.mazokuYusuke && this.styleMode === 'manga' && this.mazokuPack.bustImg)
          ? this.mazokuPack.bustImg
          : (bustBucket.bustImages.get(grp.cid) || this.styles.manga.bustImages.get(grp.cid));
        if (!bustImg) continue;

        for (const t of grp.vramTiles) vramHideMask[t] = 1;
        this.lastStats.bustHits++;

        const fx = this._detectCramEffect(mod, cramPtr, grp.pal, 0);
        const hflip = grp.hflipVotes > grp.count * 0.5;
        const radius = Math.max(8, Math.round(Math.min(bw, bh) * 0.05));

        ctx.save();
        if (fx.filter) ctx.filter = fx.filter;
        ctx.shadowColor = 'rgba(0,0,0,0.72)';
        ctx.shadowBlur = 22;

        this._roundRect(ctx, bx, by, bw, bh, radius);
        ctx.save();
        ctx.clip();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        // Aspect-cover draw so rectangular 2v2 cards keep 100% undistorted facial proportions!
        const iw = bustImg.naturalWidth || bustImg.width;
        const ih = bustImg.naturalHeight || bustImg.height;
        const cover = Math.max(bw / iw, bh / ih);
        const dw = iw * cover;
        const dh = ih * cover;
        const dx = (bw - dw) * 0.5;
        const dy = (bh - dh) * 0.32;
        if (hflip) {
          ctx.translate(bx + bw, by);
          ctx.scale(-1, 1);
          ctx.drawImage(bustImg, dx, dy, dw, dh);
        } else {
          ctx.drawImage(bustImg, bx + dx, by + dy, dw, dh);
        }
        ctx.restore();

        const borderGrad = ctx.createLinearGradient(bx, by, bx, by + bh);
        borderGrad.addColorStop(0, '#fff7cc');
        borderGrad.addColorStop(0.5, isCenter ? '#ffcf5c' : (isRight ? '#ff5b7e' : '#38e59b'));
        borderGrad.addColorStop(1, '#1a243d');
        ctx.strokeStyle = borderGrad;
        ctx.lineWidth = Math.max(3, Math.round(scaleX * 1.0));
        this._roundRect(ctx, bx + 2, by + 2, bw - 4, bh - 4, radius);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  _drawFighterImg(ctx, img, info, anchor, filterStr, scaleX, scaleY, alpha = 1.0) {
    ctx.save();
    const cx0 = info.crop_x0 ?? 0;
    const cy0 = info.crop_y0 ?? 0;
    const csz = info.crop_size ?? 128;
    const drawY = (anchor.originY + cy0) * scaleY;
    const drawW = csz * scaleX;
    const drawH = csz * scaleY;

    if (alpha < 0.999) ctx.globalAlpha = alpha;
    if (filterStr) ctx.filter = filterStr;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (!anchor.hflip) {
      ctx.drawImage(img, (anchor.originX + cx0) * scaleX, drawY, drawW, drawH);
    } else {
      const screenLeft = (anchor.mirrorSumX - (cx0 + csz)) * scaleX;
      ctx.translate(screenLeft + drawW, drawY);
      ctx.scale(-1, 1);
      ctx.drawImage(img, 0, 0, drawW, drawH);
    }
    ctx.restore();
  }

  _roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  _solveFrameAnchor(inst, fr) {
    if (!fr.subs || fr.subs.length === 0) return null;
    let normalVotes = 0, flipVotes = 0;
    const matches = [];
    for (const sat of inst.sprites) {
      const relTile = sat.tile - inst.vramBase;
      const sub = fr.subs.find(s => s.tile === relTile && s.w === sat.w && s.h === sat.h);
      if (sub) {
        const isFlipped = (sat.hflip ^ sub.hflip) !== 0;
        if (isFlipped) flipVotes++; else normalVotes++;
        matches.push({ sat, sub });
      }
    }
    if (matches.length === 0) {
      const sat = inst.sprites[0], sub = fr.subs[0];
      const isFlipped = (sat.hflip ^ sub.hflip) !== 0;
      return isFlipped
        ? { hflip: true, originX: 0, mirrorSumX: sat.x + sat.w + sub.x0, originY: sat.y - sub.y0 }
        : { hflip: false, originX: sat.x - sub.x0, mirrorSumX: 0, originY: sat.y - sub.y0 };
    }
    const hflip = flipVotes > normalVotes;
    let sumOX = 0, sumOY = 0, sumMirror = 0;
    for (const { sat, sub } of matches) {
      sumOY += (sat.y - sub.y0);
      if (!hflip) sumOX += (sat.x - sub.x0);
      else sumMirror += (sat.x + sub.x0 + sub.w);
    }
    const n = matches.length;
    return { hflip, originX: hflip ? 0 : sumOX / n, mirrorSumX: hflip ? sumMirror / n : 0, originY: sumOY / n };
  }

  _detectCramEffect(mod, cramPtr, palIdx, mirrorCopyIdx) {
    let bright = 0;
    for (let c = 1; c < 16; c++) {
      const w = mod.HEAPU16[(cramPtr >> 1) + palIdx * 16 + c];
      bright += (w & 7) + ((w >> 3) & 7) + ((w >> 6) & 7);
    }
    const mirror = MIRROR_HUE_SHIFTS[mirrorCopyIdx % MIRROR_HUE_SHIFTS.length];
    if (bright > 255) {
      // Softened eye-friendly anime hit-flash (eliminates harsh blinding white strobing!)
      return { filter: `brightness(1.42) contrast(1.06) ${mirror}`.trim() };
    }
    if (bright < 36) {
      return { filter: `brightness(${Math.max(0.22, bright / 100).toFixed(2)}) ${mirror}`.trim() };
    }
    return { filter: mirror };
  }
}
