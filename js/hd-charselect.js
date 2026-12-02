// 全高清 11 角色选人界面专属渲染器 (2K 漫画水彩底图 + 全部 11 人高清绘制 + 未选中复古压暗 + 高清顶层 1P/2P/3P/4P 光标)
// 彻底解决原版 MD 选人界面“前排5人高清+后排6人马赛克”、“幽助盖住1P箭头”和“未选中全员过亮”三大顽疾！

const CURSOR_COLORS = ['#ff3b5c', '#38a8ff', '#38e59b', '#ffcf45'];
const CURSOR_DARKS  = ['#4a0c18', '#0b2b52', '#0a3d29', '#4d3506'];
const CURSOR_LABELS = ['1P', '2P', '3P', '4P'];

// Exact 32-byte FNV-1a hashes of the 8 hardware cursor tile-0 graphics in ROM (0x24b1a0..0x24b55f):
// Works 100% accurately both in live gameplay AND after loading a savestate!
const CURSOR_TILE_HASHES = {
  '307d0aad': { slot: 0, boxSlot: 0, isCom: false, label: '1P',  color: '#ff3b5c', dark: '#4a0c18' },
  '43c473c4': { slot: 1, boxSlot: 1, isCom: false, label: '2P',  color: '#38a8ff', dark: '#0b2b52' },
  '800ce592': { slot: 2, boxSlot: 2, isCom: false, label: '3P',  color: '#38e59b', dark: '#0a3d29' },
  '95f2bd04': { slot: 3, boxSlot: 3, isCom: false, label: '4P',  color: '#ffcf45', dark: '#4d3506' },
  '1f595472': { slot: 0, boxSlot: 1, isCom: true,  label: 'COM', color: '#38a8ff', dark: '#0b2b52' },
  'cc20df8d': { slot: 1, boxSlot: 2, isCom: true,  label: 'COM', color: '#38e59b', dark: '#0a3d29' },
  'a3d03e7e': { slot: 2, boxSlot: 3, isCom: true,  label: 'COM', color: '#ffcf45', dark: '#4d3506' },
  'bf809263': { slot: 3, boxSlot: 3, isCom: true,  label: 'COM', color: '#c084fc', dark: '#361254' },
};

const FULL_CN_NAMES = [
  '幻海', '藏马', '桑原和真', '浦饭幽助', '飞影',
  '仙水忍', '阵', '树', '户愚吕兄', '酎', '户愚吕弟'
];
const BACK_ROW_CIDS = new Set([5, 7, 2, 1, 9, 10]); // 仙水, 树, 桑原, 藏马, 酎, 户愚吕弟

export class HDCharSelectRenderer {
  constructor() {
    this.bgImg = null;
    this.loaded = false;
    this._lastHoverByBox = new Map(); // boxSlot -> cid (so confirmed 1P name stays visible when picking COM!)
  }

  resetSession() {
    this._lastHoverByBox.clear();
  }

  _identifyCursor(mod, vramPtr, tile) {
    // 1. Primary: exact 32-byte VRAM tile-0 hash (works both live & from savestate!)
    let h = 2166136261;
    const base = tile * 32;
    for (let i = 0; i < 32; i++) {
      h ^= mod.HEAPU8[vramPtr + ((base + i) ^ 1)];
      h = Math.imul(h, 16777619) >>> 0;
    }
    const hex = h.toString(16).padStart(8, '0');
    if (CURSOR_TILE_HASHES[hex]) return CURSOR_TILE_HASHES[hex];

    // 2. Secondary: live ROM address mapping fallback
    const romMapPtr = mod._gpgx_get_vram_rom_map_ptr?.();
    if (romMapPtr) {
      const raddr = mod.HEAPU32[(romMapPtr >> 2) + tile];
      if (raddr >= 0x24b1a0 && raddr < 0x24b320) {
        const p = Math.min(3, Math.floor((raddr - 0x24b1a0) / 0x60));
        return { slot: p, boxSlot: p, isCom: false, label: CURSOR_LABELS[p], color: CURSOR_COLORS[p], dark: CURSOR_DARKS[p] };
      }
      if (raddr >= 0x24b3e0 && raddr < 0x24b560) {
        const p = Math.min(3, Math.floor((raddr - 0x24b3e0) / 0x60));
        const b = Math.min(3, p + 1);
        return { slot: p, boxSlot: b, isCom: true, label: 'COM', color: CURSOR_COLORS[b], dark: CURSOR_DARKS[b] };
      }
    }

    // 3. Reject non-cursor / uninitialized / transition sprites so phantom 3P/4P slots never appear!
    return null;
  }

  async loadAssets() {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => { this.bgImg = img; this.loaded = true; resolve(true); };
      img.onerror = () => resolve(false);
      img.src = './assets/hd_manga/ui/charselect_bg.webp?v=cs_v2';
    });
  }

  render(mod, charsHD, stageCtx, hdCtx, hudCtx, allFighters, vw, vh) {
    const W = hdCtx.canvas.width;
    const H = hdCtx.canvas.height;
    const scaleX = W / vw;
    const scaleY = H / vh;

    // 1. Trigger instant loading of ALL 11 fighters so zero characters stay blank!
    for (let cid = 0; cid < 11; cid++) {
      const { bucket, styleKey } = charsHD._getCharHdMap(cid);
      if (bucket.charManifests[cid] && !bucket.charLoadPromises[cid]) {
        charsHD.ensureCharLoaded(cid, styleKey);
      }
    }

    // 2. Draw 2K HD Character Select Background on stage-canvas!
    stageCtx.clearRect(0, 0, W, H);
    if (this.bgImg) {
      stageCtx.imageSmoothingEnabled = true;
      stageCtx.imageSmoothingQuality = 'high';
      stageCtx.drawImage(this.bgImg, 0, 0, W, H);
    }

    // 3. Clear & fill per-frame VRAM hide mask: hide all 11 fighters' VRAM slots + buried pixel arrows (0x10..0x3F)!
    const vramHidePtr = mod._gpgx_get_hd_hide_vram_ptr();
    const vramHideMask = mod.HEAPU8.subarray(vramHidePtr, vramHidePtr + 2048);
    vramHideMask.fill(0);

    for (const inst of allFighters) {
      const fr = charsHD.charFramesMeta[inst.cid]?.frames[inst.frameIdx];
      const cnt = Math.max(fr?.num_tiles || 48, 48);
      for (let k = 0; k < cnt && inst.vramBase + k < 2048; k++) {
        vramHideMask[inst.vramBase + k] = 1;
      }
    }
    for (let t = 0x10; t < 0x40; t++) vramHideMask[t] = 1;

    // 4. Match SAT sprites to front-row fighters (for exact 1-pixel hardware anchor!) + extract live player cursors!
    const satPtr = mod._gpgx_get_sat_ptr();
    const vramPtr = mod._gpgx_get_vram_ptr();
    const satb = mod._gpgx_get_satb();
    const wramPtr = mod._gpgx_get_work_ram_ptr();
    const r16 = (off) => mod.HEAPU16[(wramPtr + off) >> 1];

    const cursors = [];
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
        if (tile >= 0x10 && tile < 0x3C && sx >= 0 && sx <= 312 && sy >= 24 && sy <= 140) {
          const existing = cursors.find(c => Math.abs(c.y - sy) <= 4 && Math.abs(c.x - sx) <= 20);
          if (!existing) {
            cursors.push({ x: sx, y: sy, tile, slot: cursors.length });
          } else {
            if (sx < existing.x) {
              existing.x = sx;
              existing.tile = tile; // Leftmost 8x24 half carries the exact 1P/2P/3P/4P/COM tile-0 graphic!
            }
          }
        } else {
          for (const inst of allFighters) {
            if (tile >= inst.vramBase && tile < inst.vramBase + 48) {
              inst.sprites.push({
                x: sx, y: sy, w: sw, h: sh, tile,
                pal: (attr >> 13) & 3,
                hflip: (attr >> 11) & 1,
                vflip: (attr >> 12) & 1,
                satOrder: guard,
              });
              break;
            }
          }
        }
      }
      link = (sl & 0x7F) << 2;
      if (link === 0 || link >= 80 * 4) break;
    }

    // 5. Build roster list with exact screen anchor positions + real WRAM hflip bit!
    const rosterList = [];
    for (const inst of allFighters) {
      const wx = r16(inst.base + 0x08) - 128;
      const wy = r16(inst.base + 0x0C) - 128;
      const wramFlip = ((r16(inst.base + 0x24) >> 11) & 1) !== 0;
      const isBack = BACK_ROW_CIDS.has(inst.cid);
      rosterList.push({ inst, wx, wy, wramFlip, isBack, highlighted: false });
    }

    // Highlight closest fighter to each live verified cursor & record hovered name for bottom player slot box!
    for (const cur of cursors) {
      cur.meta = this._identifyCursor(mod, vramPtr, cur.tile);
      if (!cur.meta) continue;
      let best = null, bestDist = 9999;
      for (const item of rosterList) {
        const dx = item.wx - cur.x;
        const dy = (item.inst.cid === 8 ? (56 - cur.y) : (88 - cur.y)) * 0.4;
        const dist = Math.hypot(dx, dy);
        if (dist < bestDist) { bestDist = dist; best = item; }
      }
      if (best && bestDist < 40) {
        best.highlighted = true;
        cur.hoveredCid = best.inst.cid;
      }
    }

    // 6. Render ALL 11 characters in crisp 2K HD on hdCtx (Back Row 6 first, Front Row 5 in front!)
    hdCtx.clearRect(0, 0, W, H);
    const drawOrder = [...rosterList].sort((a, b) => {
      if (a.isBack !== b.isBack) return a.isBack ? -1 : 1;
      return a.wx - b.wx;
    });

    for (const item of drawOrder) {
      const { inst, wx, wramFlip, isBack, highlighted } = item;
      const { map: hdMap } = charsHD._getCharHdMap(inst.cid);
      const hdEntry = hdMap.get(inst.frameIdx) || hdMap.get(1) || hdMap.get(0);
      if (!hdEntry) continue;

      const { img, info } = hdEntry;
      const csz = info.crop_size ?? 128;
      const drawW = csz * scaleX;
      const drawH = csz * scaleY;
      const fr = charsHD.charFramesMeta[inst.cid]?.frames[inst.frameIdx];

      let ox = 0, oy = 0, hflip = false, mirrorSumX = 0;
      if (inst.sprites.length > 0 && fr) {
        // Exact 1-pixel hardware SAT anchor for front-row & live animated sprites!
        const anchor = charsHD._solveFrameAnchor(inst, fr);
        if (anchor) {
          hflip = anchor.hflip;
          ox = anchor.originX;
          oy = anchor.originY;
          mirrorSumX = anchor.mirrorSumX;
        }
        // Fine-tune Elder Toguro (cid=8) perch cleanly onto Younger Toguro's broad right shoulder-wing (unblocking face!)
        if (inst.cid === 8) {
          if (!hflip) ox += 6; else mirrorSumX += 6;
          oy += 4;
        }
      } else if (fr && fr.bbox) {
        // Exact bbox center-X, floor-line Y, and authentic WRAM hflip (fixes Kurama, Chu, and Younger Toguro facing LEFT!)
        const bb = fr.bbox;
        const cx = (bb[0] + bb[2]) * 0.5;
        const bottomY = bb[3];
        const floorLineY = isBack ? 142 : 145;
        hflip = wramFlip;
        const shiftedWx = inst.cid === 10 ? (wx + 5) : wx;
        const yOff = inst.cid === 10 ? 2 : 0;
        if (hflip) {
          mirrorSumX = shiftedWx + cx;
        } else {
          ox = shiftedWx - cx;
        }
        oy = floorLineY - bottomY + yOff;
      } else {
        ox = wx - 64;
        oy = 46;
      }

      hdCtx.save();
      hdCtx.imageSmoothingEnabled = true;
      hdCtx.imageSmoothingQuality = 'high';
      if (highlighted) {
        hdCtx.shadowColor = 'rgba(255, 224, 102, 0.9)';
        hdCtx.shadowBlur = 18;
        hdCtx.filter = 'brightness(1.06) saturate(1.08)';
      } else {
        // Authentic cohesive warm vintage sepia-dimmed look for unselected characters!
        hdCtx.filter = 'sepia(0.58) saturate(0.72) brightness(0.75)';
      }

      const cx0 = info.crop_x0 ?? 0;
      const cy0 = info.crop_y0 ?? 0;
      if (!hflip) {
        hdCtx.drawImage(img, (ox + cx0) * scaleX, (oy + cy0) * scaleY, drawW, drawH);
      } else {
        const screenLeft = (mirrorSumX - (cx0 + csz)) * scaleX;
        hdCtx.translate(screenLeft + drawW, (oy + cy0) * scaleY);
        hdCtx.scale(-1, 1);
        hdCtx.drawImage(img, 0, 0, drawW, drawH);
      }
      hdCtx.restore();
    }

    // 7. Render crisp 1080P top title bar + HD 1P/2P/3P/4P pointer arrows cleanly ON TOP on hudCtx!
    hudCtx.clearRect(0, 0, W, H);
    // Crisp 1080P top banner over pixelated "CHARACTER SELECT" bar (y ≈ 14..32 in 320x224)
    {
      const barY = 12 * scaleY;
      const barH = 22 * scaleY;
      const barX = 16 * scaleX;
      const barW = W - 32 * scaleX;
      hudCtx.save();
      const bg = hudCtx.createLinearGradient(barX, barY, barX, barY + barH);
      bg.addColorStop(0, '#0f362e');
      bg.addColorStop(0.5, '#1d6654');
      bg.addColorStop(1, '#0b2621');
      hudCtx.fillStyle = bg;
      hudCtx.fillRect(barX, barY, barW, barH);
      hudCtx.strokeStyle = '#ffdc73';
      hudCtx.lineWidth = Math.max(2, scaleX * 0.5);
      hudCtx.strokeRect(barX, barY, barW, barH);

      hudCtx.font = `900 ${Math.round(11.5 * scaleX)}px "Microsoft YaHei", "PingFang SC", sans-serif`;
      hudCtx.textAlign = 'center';
      hudCtx.textBaseline = 'middle';
      hudCtx.shadowColor = 'rgba(0,0,0,0.9)';
      hudCtx.shadowBlur = 10;
      const tg = hudCtx.createLinearGradient(0, barY, 0, barY + barH);
      tg.addColorStop(0, '#fffdf0');
      tg.addColorStop(1, '#ffcf5c');
      hudCtx.fillStyle = tg;
      hudCtx.fillText('选择参战角色  ·  CHARACTER SELECT', W * 0.5, barY + barH * 0.52);
      hudCtx.restore();
    }
    const activeBoxes = new Set();
    for (const cur of cursors) {
      const meta = this._identifyCursor(mod, vramPtr, cur.tile);
      if (!meta) continue;
      const color = meta.color;
      const dark = meta.dark;
      const label = meta.label;
      const boxSlot = meta.boxSlot;
      activeBoxes.add(boxSlot);
      if (!meta.isCom) {
        // If player backed out to 1P selection, clear stale COM remembered name in boxSlot+1
        this._lastHoverByBox.delete(boxSlot + 1);
      }
      if (cur.hoveredCid !== undefined) {
        this._lastHoverByBox.set(boxSlot, cur.hoveredCid);
      }

      const ax = (cur.x + 4) * scaleX;
      const ay = (cur.y + 10) * scaleY;
      const pulse = 1 + 0.05 * Math.sin(performance.now() * 0.01);

      hudCtx.save();
      hudCtx.translate(ax, ay);
      hudCtx.scale(pulse, pulse);
      hudCtx.shadowColor = 'rgba(0, 0, 0, 0.85)';
      hudCtx.shadowBlur = 12;

      const sz = 12 * scaleX;
      hudCtx.beginPath();
      hudCtx.moveTo(-sz * 0.2, sz * 0.9);
      hudCtx.lineTo(-sz * 0.05, -sz * 0.15);
      hudCtx.lineTo(sz * 0.35, sz * 0.18);
      hudCtx.lineTo(sz * 1.15, -sz * 0.65);
      hudCtx.lineTo(sz * 1.55, -sz * 0.25);
      hudCtx.lineTo(sz * 0.75, sz * 0.58);
      hudCtx.lineTo(sz * 1.05, sz * 0.88);
      hudCtx.closePath();

      const grad = hudCtx.createLinearGradient(-sz, -sz, sz * 1.5, sz);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.35, color);
      grad.addColorStop(1, dark);
      hudCtx.fillStyle = grad;
      hudCtx.fill();
      hudCtx.lineWidth = Math.max(2.5, scaleX * 0.65);
      hudCtx.strokeStyle = '#fff9d6';
      hudCtx.stroke();

      hudCtx.font = `900 ${Math.round((meta.isCom ? 7.2 : 8.8) * scaleX)}px "Microsoft YaHei", sans-serif`;
      hudCtx.textAlign = 'center';
      hudCtx.textBaseline = 'middle';
      hudCtx.fillStyle = '#ffffff';
      hudCtx.shadowBlur = 6;
      hudCtx.fillText(label, sz * 0.82, -sz * 0.02);
      hudCtx.restore();

      // Draw crisp 1080P hovered fighter name cleanly inside the active player/COM bottom slot box!
      if (cur.hoveredCid !== undefined) {
        const fname = (cur.hoveredCid === 3 && charsHD.mazokuYusuke) ? '魔人幽助' : (FULL_CN_NAMES[cur.hoveredCid] || '');
        this._drawSlotName(hudCtx, boxSlot, fname, color, false, scaleX, scaleY);
      }
    }

    // Also keep previously confirmed slot names (e.g. 1P's locked pick in slot 0 while picking COM in slot 1!)
    for (const [bSlot, cid] of this._lastHoverByBox.entries()) {
      if (activeBoxes.has(bSlot)) continue;
      const fname = (cid === 3 && charsHD.mazokuYusuke) ? '魔人幽助' : FULL_CN_NAMES[cid];
      if (!fname) continue;
      this._drawSlotName(hudCtx, bSlot, `${fname} ✓`, CURSOR_COLORS[bSlot % CURSOR_COLORS.length], true, scaleX, scaleY);
    }

    return true;
  }

  _drawSlotName(hudCtx, boxSlot, text, color, isConfirmed, scaleX, scaleY) {
    const boxCenterX = (42 + (boxSlot % 4) * 80) * scaleX;
    const nameY = 192 * scaleY;
    hudCtx.save();
    hudCtx.font = `900 ${Math.round((isConfirmed ? 11.5 : 13.5) * scaleX)}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    hudCtx.textAlign = 'center';
    hudCtx.textBaseline = 'middle';
    hudCtx.shadowColor = 'rgba(0, 0, 0, 0.95)';
    hudCtx.shadowBlur = 10;
    hudCtx.lineWidth = Math.max(3, scaleX * 0.85);
    hudCtx.strokeStyle = '#0c1222';
    hudCtx.strokeText(text, boxCenterX, nameY);
    const ng = hudCtx.createLinearGradient(boxCenterX, nameY - 12 * scaleY, boxCenterX, nameY + 12 * scaleY);
    ng.addColorStop(0, '#fff9d6');
    ng.addColorStop(1, isConfirmed ? '#7bf5c2' : color);
    hudCtx.fillStyle = ng;
    hudCtx.fillText(text, boxCenterX, nameY);
    hudCtx.restore();
  }
}
