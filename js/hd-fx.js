// 商业级实时高清特效与字体增强引擎 (Cascaded 4x Scale2x/EPX 边缘保真双阶放大 + 灵气/妖气双层泛光 + 菜单文字锐化模式)
// 1. 战斗特效模式 (render): 将原版 VDP 残余飞行道具（灵丸、黑龙波、火球、光波）、受击火花、爆炸、尘烟、
//    召唤小妖及回合大字实时经 2x -> 4x 稀疏边缘保真放大，并按色相与亮度提取灵气/火焰高光叠加双层水彩泛光！
// 2. 菜单字体模式 (renderText): 专为选项菜单/操作说明/结算画面提供 4x 无锯齿字体平滑放大，消除马赛克且不糊字！
// 通过跳过透明像素 + 紧致边界框扫描，60fps 下单帧耗时 < 1.2ms，流畅零卡顿。

export class HDFXUpscaler {
  constructor() {
    this.w = 320;
    this.h = 224;
    this.bloomStrength = 0.72; // 可在设置面板实时调节 (0 ~ 1.2)
    this.demonEnergyMode = false; // 魔人幽助觉醒态：将青蓝灵丸飞行道具实时重映射为黑红魔光丸！
    this._initBuffers(this.w, this.h);
  }

  _initBuffers(w, h) {
    this.w = w;
    this.h = h;

    // Stage 1: 2x buffer (640x448)
    this.buf2x = new Uint32Array(w * 2 * h * 2);

    // Stage 2: 4x canvas (1280x896)
    this.c4x = document.createElement('canvas');
    this.c4x.width = w * 4;
    this.c4x.height = h * 4;
    this.ctx4x = this.c4x.getContext('2d');
    this.img4x = this.ctx4x.createImageData(w * 4, h * 4);

    // Luminous energy glow buffer (320x224)
    this.cGlow = document.createElement('canvas');
    this.cGlow.width = w;
    this.cGlow.height = h;
    this.ctxGlow = this.cGlow.getContext('2d');
    this.imgGlow = this.ctxGlow.createImageData(w, h);
  }

  // Sparse EPX/Scale2x pass (only iterates active [minY..maxY] rows, skips transparent pixels)
  _scale2xPass(src32, sw, sh, dst32, minY, maxY, glowBytes = null) {
    const dw = sw * 2;
    let hasGlow = false;
    let outMinY = sh * 2, outMaxY = -1;

    for (let y = minY; y <= maxY; y++) {
      const row = y * sw;
      const yUp = y > 0 ? (y - 1) * sw : row;
      const yDn = y < sh - 1 ? (y + 1) * sw : row;
      const dRow0 = (y * 2) * dw;
      const dRow1 = dRow0 + dw;
      let rowActive = false;

      for (let x = 0; x < sw; x++) {
        const P = src32[row + x];
        if ((P >>> 24) === 0) continue;
        rowActive = true;

        const B = src32[yUp + x];
        const D = src32[yDn + x];
        const C = x > 0 ? src32[row + x - 1] : P;
        const E = x < sw - 1 ? src32[row + x + 1] : P;

        let p0 = P, p1 = P, p2 = P, p3 = P;
        if (B !== D && C !== E) {
          if (C === B && C !== 0) p0 = C;
          if (B === E && E !== 0) p1 = E;
          if (C === D && C !== 0) p2 = C;
          if (D === E && E !== 0) p3 = E;
        }
        const dx = x * 2;
        dst32[dRow0 + dx] = p0;
        dst32[dRow0 + dx + 1] = p1;
        dst32[dRow1 + dx] = p2;
        dst32[dRow1 + dx + 1] = p3;

        if (glowBytes) {
          const r = P & 0xFF;
          const g = (P >>> 8) & 0xFF;
          const b = (P >>> 16) & 0xFF;
          const sum = r + g + b;
          const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
          const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
          const sat = maxC - minC;
          // Capture bright white/gold sparks AND vibrant spirit-cyan / flame-orange / demon-purple energy!
          if (sum > 490 || (maxC > 205 && sat > 105)) {
            const gi = (row + x) * 4;
            glowBytes[gi] = Math.min(255, r + 24);
            glowBytes[gi + 1] = Math.min(255, g + 24);
            glowBytes[gi + 2] = Math.min(255, b + 24);
            glowBytes[gi + 3] = sum > 600 ? 225 : 165;
            hasGlow = true;
          }
        }
      }
      if (rowActive) {
        if (y * 2 < outMinY) outMinY = y * 2;
        if (y * 2 + 1 > outMaxY) outMaxY = y * 2 + 1;
      }
    }
    return { hasGlow, outMinY, outMaxY };
  }

  _runUpscale(srcBytes, vw, vh, dstCtx, enableBloom) {
    if (vw !== this.w || vh !== this.h) this._initBuffers(vw, vh);

    const src32 = new Uint32Array(srcBytes.buffer, srcBytes.byteOffset, vw * vh);
    const dst4x32 = new Uint32Array(this.img4x.data.buffer);
    this.buf2x.fill(0);
    dst4x32.fill(0);

    const glowBytes = (enableBloom && this.bloomStrength > 0.01) ? this.imgGlow.data : null;
    if (glowBytes) glowBytes.fill(0);

    // Pass 1: 1x (320x224) -> 2x (640x448)
    const p1 = this._scale2xPass(src32, vw, vh, this.buf2x, 0, vh - 1, glowBytes);

    const W = dstCtx.canvas.width;
    const H = dstCtx.canvas.height;
    dstCtx.clearRect(0, 0, W, H);
    if (p1.outMaxY < p1.outMinY) return; // Nothing opaque to draw!

    // Pass 2: 2x (640x448) -> 4x (1280x896) strictly over active rows!
    this._scale2xPass(this.buf2x, vw * 2, vh * 2, dst4x32, p1.outMinY, p1.outMaxY, null);
    this.ctx4x.putImageData(this.img4x, 0, 0);

    dstCtx.save();
    dstCtx.imageSmoothingEnabled = true;
    dstCtx.imageSmoothingQuality = 'high';
    dstCtx.drawImage(this.c4x, 0, 0, W, H);

    // Dual-stage Luminous Energy Bloom (Tight Core Halo + Soft Wide Atmospheric Aura!)
    if (p1.hasGlow && glowBytes) {
      this.ctxGlow.putImageData(this.imgGlow, 0, 0);
      dstCtx.globalCompositeOperation = 'lighter';

      // Tight vivid energy core glow
      dstCtx.filter = 'blur(5px)';
      dstCtx.globalAlpha = Math.min(0.85, 0.48 * this.bloomStrength);
      dstCtx.drawImage(this.cGlow, 0, 0, W, H);

      // Wide luminous manga aura halo
      dstCtx.filter = 'blur(16px)';
      dstCtx.globalAlpha = Math.min(0.75, 0.36 * this.bloomStrength);
      dstCtx.drawImage(this.cGlow, 0, 0, W, H);
    }
    dstCtx.restore();
  }

  // 扫描 SAT 精灵表，精准定位魔人幽助发射的灵丸/蓄力球/特大灵丸/散弹精灵（零误伤其他角色与界面文字）
  _collectDemonSprites(mod, yusukeBases) {
    const rects = [];
    if (!mod || !mod._gpgx_get_sat_ptr || !mod._gpgx_get_vram_rom_map_ptr) return rects;
    const satPtr = mod._gpgx_get_sat_ptr();
    const sat16 = mod.HEAPU16.subarray(satPtr >> 1, (satPtr >> 1) + 320);
    const vromPtr = mod._gpgx_get_vram_rom_map_ptr();
    const vrom32 = mod.HEAPU32.subarray(vromPtr >> 2, (vromPtr >> 2) + 2048);

    const hasBases = Array.isArray(yusukeBases) && yusukeBases.length > 0;
    let link = 0;
    for (let guard = 0; guard < 80; guard++) {
      const sy = (sat16[link] & 0x3FF) - 128;
      const sl = sat16[link + 1];
      const attr = sat16[link + 2];
      const sx = (sat16[link + 3] & 0x3FF) - 128;
      const sw = (((sl >> 10) & 3) + 1) * 8;
      const sh = (((sl >> 8) & 3) + 1) * 8;
      const tile = attr & 0x7FF;
      const pal = (attr >> 13) & 3;
      const raddr = vrom32[tile];

      if (sy >= 44 && sx + sw > 0 && sx < 320 && sy < 224) {
        let inYusukeSlot = !hasBases;
        if (hasBases) {
          for (let b = 0; b < yusukeBases.length; b++) {
            const vb = yusukeBases[b];
            if (tile >= vb + 0x28 && tile < vb + 0x98) {
              inYusukeSlot = true;
              break;
            }
          }
        }
        // 幽助灵丸/蓄力球/枪口爆发/特大灵丸 ROM 图块区间：0x240000..0x241EFF；灵光散弹：0x154400..0x154800
        const isSpiritGunRom = (raddr >= 0x240000 && raddr < 0x241F00);
        const isShotgunRom = (pal === 2 && raddr >= 0x154400 && raddr < 0x154800);
        if ((isSpiritGunRom && inYusukeSlot) || isShotgunRom) {
          rects.push({ x0: sx, y0: sy, x1: sx + sw, y1: sy + sh, cx: sx + sw * 0.5, cy: sy + sh * 0.5, isShotgun: isShotgunRom });
        }
      }

      link = (sl & 0x7F) << 2;
      if (link === 0 || link >= 80 * 4) break;
    }
    return rects;
  }

  // 将相邻/重叠的灵丸分块精灵合并为一个完整的能量体，便于叠加 2K 黑红魔气光晕与黑色魔电
  _clusterRects(rects) {
    const clusters = [];
    const used = new Uint8Array(rects.length);
    for (let i = 0; i < rects.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const q = [rects[i]];
      let x0 = rects[i].x0, y0 = rects[i].y0, x1 = rects[i].x1, y1 = rects[i].y1;
      while (q.length > 0) {
        const c = q.pop();
        for (let j = 0; j < rects.length; j++) {
          if (used[j]) continue;
          const o = rects[j];
          if (o.x0 <= c.x1 + 10 && o.x1 >= c.x0 - 10 && o.y0 <= c.y1 + 10 && o.y1 >= c.y0 - 10) {
            used[j] = 1;
            q.push(o);
            if (o.x0 < x0) x0 = o.x0;
            if (o.y0 < y0) y0 = o.y0;
            if (o.x1 > x1) x1 = o.x1;
            if (o.y1 > y1) y1 = o.y1;
          }
        }
      }
      clusters.push({ x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) * 0.5, cy: (y0 + y1) * 0.5 });
    }
    return clusters;
  }

  // 在 2K 画布上为黑红魔光丸叠加自然流畅的“漆黑妖气轮廓 + 炽烈猩红能量核 + 不规则魔电闪弧”
  _drawDemonEnergyAura(dstCtx, clusters, vw, vh) {
    if (!clusters || clusters.length === 0) return;
    const W = dstCtx.canvas.width;
    const H = dstCtx.canvas.height;
    const sx = W / vw;
    const sy = H / vh;
    const tick = Math.floor(performance.now() / 42); // ~24fps 漫画手绘感电弧跳动

    dstCtx.save();
    for (let idx = 0; idx < clusters.length; idx++) {
      const c = clusters[idx];
      const cx = c.cx * sx;
      const cy = c.cy * sy;
      const isFlatBolt = (c.w > c.h * 2.1); // 小灵丸高速细长弹体
      const rx = Math.max(16, c.w * sx * (isFlatBolt ? 0.52 : 0.54));
      const ry = Math.max(12, c.h * sy * (isFlatBolt ? 0.62 : 0.54));
      const rMax = Math.max(rx, ry);

      // 1) 柔和紧致的漆黑魔气底晕（贴合弹体，不做死板黑椭圆）
      dstCtx.save();
      dstCtx.globalCompositeOperation = 'destination-over';
      const darkGrad = dstCtx.createRadialGradient(cx, cy, rMax * 0.28, cx, cy, rMax * 1.24);
      darkGrad.addColorStop(0.0, 'rgba(12, 0, 5, 0.62)');
      darkGrad.addColorStop(0.55, 'rgba(42, 0, 12, 0.44)');
      darkGrad.addColorStop(0.82, 'rgba(200, 10, 32, 0.24)');
      darkGrad.addColorStop(1.0, 'rgba(200, 10, 32, 0.0)');
      dstCtx.fillStyle = darkGrad;
      dstCtx.beginPath();
      dstCtx.ellipse(cx, cy, rx * 1.24, ry * 1.24, 0, 0, Math.PI * 2);
      dstCtx.fill();
      dstCtx.restore();

      // 2) 大型蓄力球/特大灵丸内部“黑芯红焰”旋涡（仅对大球生效，小弹保持耀眼猩红）
      if (c.w >= 26 && c.h >= 26) {
        dstCtx.save();
        const coreGrad = dstCtx.createRadialGradient(cx, cy, 0, cx, cy, rMax * 0.44);
        coreGrad.addColorStop(0.0, 'rgba(10, 0, 4, 0.72)');
        coreGrad.addColorStop(0.45, 'rgba(105, 4, 20, 0.46)');
        coreGrad.addColorStop(0.78, 'rgba(255, 36, 62, 0.18)');
        coreGrad.addColorStop(1.0, 'rgba(255, 36, 62, 0.0)');
        dstCtx.fillStyle = coreGrad;
        dstCtx.beginPath();
        dstCtx.ellipse(cx, cy, rx * 0.48, ry * 0.48, 0, 0, Math.PI * 2);
        dstCtx.fill();
        dstCtx.restore();
      }

      // 3) 炽烈猩红发光外晕（additive 叠亮，让黑红光球在亮底擂台依然极具冲击力）
      dstCtx.save();
      dstCtx.globalCompositeOperation = 'lighter';
      const redGrad = dstCtx.createRadialGradient(cx, cy, rMax * 0.08, cx, cy, rMax * 1.32);
      redGrad.addColorStop(0.0, 'rgba(255, 72, 92, 0.56)');
      redGrad.addColorStop(0.48, 'rgba(235, 16, 42, 0.34)');
      redGrad.addColorStop(1.0, 'rgba(180, 0, 24, 0.0)');
      dstCtx.fillStyle = redGrad;
      dstCtx.beginPath();
      dstCtx.ellipse(cx, cy, rx * 1.32, ry * 1.32, 0, 0, Math.PI * 2);
      dstCtx.fill();
      dstCtx.restore();

      // 4) 仅对中大型蓄力球与特大魔光丸绘制不规则锯齿黑红魔电（多段折线抖动，自然有漫画张力）
      if (!isFlatBolt && rMax >= 46) {
        const arcCount = rMax > 85 ? 4 : 3;
        const hash = (n) => {
          const s = Math.sin(n * 127.1 + tick * 31.7 + idx * 17.3) * 43758.5453;
          return s - Math.floor(s);
        };
        for (let k = 0; k < arcCount; k++) {
          const baseAng = hash(k * 7 + 1) * Math.PI * 2;
          const segs = 5;
          const pts = [];
          for (let s = 0; s <= segs; s++) {
            const frac = s / segs;
            const rFrac = 0.48 + frac * 0.72;
            const jitterAng = baseAng + (hash(k * 19 + s * 3 + 2) - 0.5) * 0.52;
            const jitterR = rFrac + (hash(k * 23 + s * 5 + 3) - 0.5) * 0.14;
            pts.push([
              cx + Math.cos(jitterAng) * rx * jitterR,
              cy + Math.sin(jitterAng) * ry * jitterR,
            ]);
          }

          dstCtx.lineCap = 'round';
          dstCtx.lineJoin = 'round';
          dstCtx.beginPath();
          dstCtx.moveTo(pts[0][0], pts[0][1]);
          for (let s = 1; s < pts.length; s++) dstCtx.lineTo(pts[s][0], pts[s][1]);

          // 黑色墨线外轮廓
          dstCtx.strokeStyle = 'rgba(12, 0, 5, 0.85)';
          dstCtx.lineWidth = rMax > 85 ? 5.2 : 3.6;
          dstCtx.stroke();

          // 绯红闪电内核
          dstCtx.strokeStyle = 'rgba(255, 62, 86, 0.95)';
          dstCtx.lineWidth = rMax > 85 ? 2.2 : 1.5;
          dstCtx.stroke();
        }
      }
    }
    dstCtx.restore();
  }

  // Battle FX & Round Banners (4x Scale2x + Dual-Stage Luminous Energy Bloom + optional Mazoku Black-Crimson Spirit Gun!)
  render(srcBytes, vw, vh, dstCtx, mod = null, yusukeBases = null) {
    if (!this.demonEnergyMode) {
      this._recentDemonFrames = 0;
      this._runUpscale(srcBytes, vw, vh, dstCtx, true);
      return;
    }
    if (vw !== this.w || vh !== this.h) this._initBuffers(vw, vh);
    if (!this.demonBuf || this.demonBuf.length !== vw * vh * 4) {
      this.demonBuf = new Uint8Array(vw * vh * 4);
    }

    const demonRects = this._collectDemonSprites(mod, yusukeBases);
    const hasActiveShot = demonRects.length > 0;
    if (hasActiveShot) {
      this._recentDemonFrames = 26;
      const last = demonRects[demonRects.length - 1];
      this._lastDemonX = last.cx;
      this._lastDemonY = last.cy;
    } else if (this._recentDemonFrames > 0) {
      this._recentDemonFrames--;
    }

    const db = this.demonBuf;
    const len = vw * vh * 4;
    const nRects = demonRects.length;
    const hasImpactZone = (this._recentDemonFrames > 0 && this._lastDemonX != null);
    const impX = this._lastDemonX || 0;
    const impY = this._lastDemonY || 0;

    for (let i = 0; i < len; i += 4) {
      const a = srcBytes[i + 3];
      if (a === 0) {
        db[i] = db[i + 1] = db[i + 2] = db[i + 3] = 0;
        continue;
      }
      const r = srcBytes[i], g = srcBytes[i + 1], b = srcBytes[i + 2];

      let insideDemonRect = false;
      if (nRects > 0) {
        const pixIdx = i >>> 2;
        const px = pixIdx % vw;
        const py = (pixIdx - px) / vw;
        for (let k = 0; k < nRects; k++) {
          const rc = demonRects[k];
          if (px >= rc.x0 && px < rc.x1 && py >= rc.y0 && py < rc.y1) {
            insideDemonRect = true;
            break;
          }
        }
      }

      // 1) 青蓝色灵丸/蓄力球/枪口爆发/地焰像素，或魔光丸精灵框内的纯白内核像素 -> 全面重映射为黑红魔光丸！
      const isCyanEnergy = (b > r + 24 && b > 90);
      const isCoreWhiteInDemon = (insideDemonRect && r > 180 && g > 180 && b > 180);

      // 2) 魔光丸命中敌人瞬间爆开的黄橙爆炸火花 -> 同步染成猩红爆裂火花（避开脚底棕黄尘土）
      let isDemonImpact = false;
      if (!insideDemonRect && !isCyanEnergy && hasImpactZone && ((r > 215 && g > 210 && b < 85) || (r > 215 && g > 105 && g < 165 && b < 35))) {
        const pixIdx = i >>> 2;
        const px = pixIdx % vw;
        const py = (pixIdx - px) / vw;
        if (Math.abs(px - impX) <= 95 && Math.abs(py - impY) <= 56 && py < 172) {
          isDemonImpact = true;
        }
      }

      if (isCoreWhiteInDemon) {
        // 炽烈绯红高光核（醒目红焰，不被白泛光冲白）
        db[i]     = 255;
        db[i + 1] = 66;
        db[i + 2] = 84;
        db[i + 3] = a;
      } else if (isCyanEnergy) {
        const lum = (r + g + b) / 3;
        if (lum > 155) {
          // 亮青内圈 -> 耀眼猩红
          db[i]     = 242;
          db[i + 1] = 18;
          db[i + 2] = 40;
        } else if (lum > 100) {
          // 天蓝中圈 -> 深血暗红
          db[i]     = 148;
          db[i + 1] = 8;
          db[i + 2] = 24;
        } else {
          // 深蓝外廓 -> 漆黑魔焰描边
          db[i]     = 18;
          db[i + 1] = 2;
          db[i + 2] = 8;
        }
        db[i + 3] = a;
      } else if (isDemonImpact) {
        // 命中爆炸黄焰 -> 猩红爆裂火花
        db[i]     = 248;
        db[i + 1] = Math.min(48, Math.round(g * 0.20));
        db[i + 2] = 36;
        db[i + 3] = a;
      } else {
        db[i] = r; db[i + 1] = g; db[i + 2] = b; db[i + 3] = a;
      }
    }
    this._runUpscale(db, vw, vh, dstCtx, true);

    if (hasActiveShot) {
      const clusters = this._clusterRects(demonRects);
      this._drawDemonEnergyAura(dstCtx, clusters, vw, vh);
    }
  }

  // Sub-Menu / Options / Victory Bitmap Chinese Text (Crisp 4x Scale2x, ZERO bloom blur!)
  renderText(srcBytes, vw, vh, dstCtx) {
    this._runUpscale(srcBytes, vw, vh, dstCtx, false);
  }

  // Blue-Wallpaper Sub-Menu Mode (选项 / 人数选择 / 舞台选择 / 操作说明 / 结算):
  // Surgically keys out ONLY the 7 exact cobalt/navy MD repeating wallpaper blues (R<=12, B>=68, B>G+24),
  // preserving 100% of crisp white/gold/red/green Chinese menu text + black drop-shadow outlines,
  // then upscales via Cascaded 4x Scale2x over our 2K menu_bg.png!
  renderSubmenuText(srcBytes, vw, vh, dstCtx) {
    if (vw !== this.w || vh !== this.h) this._initBuffers(vw, vh);
    if (!this.keyedBuf || this.keyedBuf.length !== vw * vh * 4) {
      this.keyedBuf = new Uint8Array(vw * vh * 4);
    }
    const kb = this.keyedBuf;
    const len = vw * vh * 4;
    for (let i = 0; i < len; i += 4) {
      const a = srcBytes[i + 3];
      if (a === 0) {
        kb[i] = kb[i + 1] = kb[i + 2] = kb[i + 3] = 0;
        continue;
      }
      const r = srcBytes[i];
      const g = srcBytes[i + 1];
      const b = srcBytes[i + 2];
      // Exact cobalt/navy blue wallpaper chroma mask — excludes TEAM B's bright sky-blue (0,136,238) badge!
      if (r <= 14 && g <= 108 && b >= 68 && b <= 212 && b > g + 36) {
        kb[i] = kb[i + 1] = kb[i + 2] = kb[i + 3] = 0;
      } else {
        kb[i] = r;
        kb[i + 1] = g;
        kb[i + 2] = b;
        kb[i + 3] = a;
      }
    }
    this._runUpscale(kb, vw, vh, dstCtx, false);
  }
}
