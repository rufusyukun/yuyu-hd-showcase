// 商业级全高清界面与菜单引擎 (标题界面 / 主菜单 / 模式选择 / 选项底图 / VS 对决过场)
// 100% 同步 MD 原版 ROM 的状态机与游标逻辑，把原版像素壁纸、锯齿书法 Logo 和模糊点阵选项全面升级为 2K 艺术底图 + 1080P 矢量高清中文 UI！

const FULL_CN_NAMES = [
  '幻海', '藏马', '桑原和真', '浦饭幽助', '飞影',
  '仙水忍', '阵', '树', '户愚吕兄', '酎', '户愚吕弟'
];

// Known MD Plane-A+B / Plane-B menu screen signatures verified against ROM
const SIG_TITLE_PRESS_A = '8d5d1157';
const SIG_TITLE_PRESS_B = '337061e1';
const SIG_TITLE_MENU    = 'e6a98b46'; // 开始游戏 / 选项
const SIG_MODE_SELECT   = '564fdf27'; // 挑战赛 / 练习比赛 / 锦标赛
const SIG_VS_SCREEN     = 'bc6d0ee0'; // 1 回战 对决过场
const SIG_OPTIONS       = '7ca2d3e6'; // 选项界面
const BGB_TITLE_PAPER   = '2bc31fd1'; // 标题页浅米色和纸底纹
const BGB_BLUE_WALL     = '8a816655'; // 经典深蓝幽游白书循环背景（选项/操作说明/模式/VS/结算）

export class HDMenuRenderer {
  constructor() {
    this.titleBg = null;
    this.logoImg = null;
    this.menuBg  = null;
    this.vsBg    = null;
    this.loaded  = false;
    this._embers = Array.from({ length: 28 }, (_, i) => ({
      x: (i * 73.1) % 100,
      y: (i * 41.7) % 100,
      r: 1.5 + (i % 4) * 1.1,
      spd: 0.008 + (i % 5) * 0.004,
      hue: i % 3 === 0 ? '#6ef7c8' : (i % 3 === 1 ? '#ffe082' : '#63b8ff'),
    }));
  }

  async loadAssets() {
    const v = 'ui_v1';
    const load = (url) => new Promise((res) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => res(null);
      im.src = `${url}?v=${v}`;
    });
    const [t, l, m, vs] = await Promise.all([
      load('./assets/hd_manga/ui/title_bg.webp'),
      load('./assets/hd_manga/ui/game_logo.webp'),
      load('./assets/hd_manga/ui/menu_bg.webp'),
      load('./assets/hd_manga/ui/vs_bg.webp'),
    ]);
    this.titleBg = t;
    this.logoImg = l;
    this.menuBg  = m;
    this.vsBg    = vs;
    this.loaded  = !!(t || m || vs);
    return this.loaded;
  }

  _computeMenuSigs(mod) {
    const vramPtr = mod._gpgx_get_vram_ptr();
    const ntbb = mod._gpgx_get_ntbb();
    const ntab = mod._gpgx_get_ntab();
    let hFull = 2166136261 >>> 0;
    for (let ty = 8; ty < 24; ty++) {
      for (let tx = 0; tx < 64; tx += 2) {
        hFull ^= (mod.HEAPU16[(vramPtr + ntbb + (ty * 64 + tx) * 2) >> 1] & 0x7FF);
        hFull = Math.imul(hFull, 16777619) >>> 0;
      }
    }
    for (let ty = 10; ty < 26; ty++) {
      for (let tx = 0; tx < 64; tx += 2) {
        hFull ^= (mod.HEAPU16[(vramPtr + ntab + (ty * 64 + tx) * 2) >> 1] & 0x7FF);
        hFull = Math.imul(hFull, 16777619) >>> 0;
      }
    }
    let hB = 2166136261 >>> 0;
    for (let ty = 0; ty < 28; ty += 2) {
      for (let tx = 0; tx < 40; tx += 2) {
        hB ^= (mod.HEAPU16[(vramPtr + ntbb + (ty * 64 + tx) * 2) >> 1] & 0x7FF);
        hB = Math.imul(hB, 16777619) >>> 0;
      }
    }
    return {
      sig: hFull.toString(16).padStart(8, '0'),
      bgB: hB.toString(16).padStart(8, '0'),
    };
  }

  _scanFlameCursors(mod) {
    const satPtr = mod._gpgx_get_sat_ptr();
    const vramPtr = mod._gpgx_get_vram_ptr();
    const satb = mod._gpgx_get_satb();
    const out = [];
    let link = 0;
    for (let i = 0; i < 40; i++) {
      const yw = mod.HEAPU16[(satPtr >> 1) + link];
      const sl = mod.HEAPU16[(satPtr >> 1) + link + 1];
      const attr = mod.HEAPU16[((vramPtr + satb) >> 1) + link + 2];
      const xw = mod.HEAPU16[((vramPtr + satb) >> 1) + link + 3];
      const tile = attr & 0x7FF;
      const pal = (attr >> 13) & 3;
      const szb = (sl >> 8) & 0xF;
      const sw = (((szb >> 2) & 3) + 1) * 8;
      const sh = ((szb & 3) + 1) * 8;
      // Strict match for the authentic 16x16 menu flame cursor (tile=0x04, pal=1) —
      // NEVER falsely matches TEAM SELECT's "玩家-1" badge (tile=0x09, 24x16, pal=0)!
      if ((xw & 0x1FF) !== 0 && tile === 0x04 && sw === 16 && sh === 16 && pal === 1) {
        out.push({ x: (xw & 0x1FF) - 128, y: (yw & 0x1FF) - 128, tile });
      }
      link = (sl & 0x7F) << 2;
      if (link === 0 || link >= 80 * 4) break;
    }
    return out;
  }

  // Returns { active, mode, label, hideBaseCanvas, transparentBg }
  detectAndRender(mod, stageCtx, hudCtx, charsHD, vw, vh, styleMode, bustHits) {
    if (styleMode === 'raw' || !this.loaded) {
      return { active: false, mode: null, label: '', hideBaseCanvas: false, transparentBg: false };
    }
    const { sig, bgB } = this._computeMenuSigs(mod);
    const cursors = this._scanFlameCursors(mod);
    const W = stageCtx.canvas.width;
    const H = stageCtx.canvas.height;
    const now = performance.now();

    // 1. TITLE SCREEN (Press Start OR Start/Options 2-item Menu)
    if (sig === SIG_TITLE_PRESS_A || sig === SIG_TITLE_PRESS_B || sig === SIG_TITLE_MENU || bgB === BGB_TITLE_PAPER) {
      const hasMenu = (sig === SIG_TITLE_MENU) || cursors.length > 0;
      const selectedIdx = (cursors.length > 0 && cursors[0].y >= 150) ? 1 : 0;
      this._drawBgCover(stageCtx, this.titleBg, W, H, 'rgba(6, 10, 22, 0.25)');
      this._drawEmbers(stageCtx, W, H, now);
      this._renderTitleOverlay(hudCtx, W, H, now, hasMenu, selectedIdx);
      return {
        active: true,
        mode: hasMenu ? 'title_menu' : 'title',
        label: hasMenu ? '主标题菜单' : '游戏标题界面',
        hideBaseCanvas: true,
        transparentBg: false,
      };
    }

    // 2. MODE SELECT SCREEN (挑战赛 / 练习比赛 / 锦标赛)
    if (sig === SIG_MODE_SELECT) {
      let sel = 0;
      if (cursors.length > 0) {
        const cy = cursors[0].y;
        sel = cy < 98 ? 0 : (cy < 122 ? 1 : 2);
      }
      this._drawBgCover(stageCtx, this.menuBg, W, H, 'rgba(6, 10, 22, 0.20)');
      this._drawEmbers(stageCtx, W, H, now);
      this._renderModeSelectOverlay(hudCtx, W, H, now, sel);
      return {
        active: true,
        mode: 'mode_select',
        label: '游戏模式选择',
        hideBaseCanvas: true,
        transparentBg: false,
      };
    }

    // 3. VS SCREEN (Genuine Left-vs-Right VS layout ONLY — never mis-triggers on Victory Quote screens!)
    if (sig === SIG_VS_SCREEN || (bustHits >= 2 && charsHD.lastStats.isVsLayout)) {
      this._drawBgCover(stageCtx, this.vsBg || this.menuBg, W, H, 'rgba(4, 8, 18, 0.14)');
      this._renderVsEmblem(hudCtx, W, H, now);
      return {
        active: true,
        mode: 'vs_screen',
        label: 'VS 对决过场',
        hideBaseCanvas: false, // Keep scaled Chinese Round/Name text cleanly via fxUpscaler.renderText!
        transparentBg: true,   // Hide ugly repeating blue Plane B wallpaper!
      };
    }

    // 4. OPTIONS & ANY OTHER BLUE-WALLPAPER SUB-MENU (选项 / 人数模式 / ENTRY / TEAM SELECT / 舞台选择 / 胜负结算)
    if (sig === SIG_OPTIONS || bgB === BGB_BLUE_WALL) {
      this._drawBgCover(stageCtx, this.menuBg, W, H, 'rgba(5, 9, 20, 0.34)');
      this._drawEmbers(stageCtx, W, H, now);
      // Hide ONLY the authentic 16x16 flame cursor tiles (0x04..0x07) when a real flame cursor is active!
      if (cursors.length > 0) {
        const vramHidePtr = mod._gpgx_get_hd_hide_vram_ptr();
        const vramHideMask = mod.HEAPU8.subarray(vramHidePtr, vramHidePtr + 2048);
        for (let t = 0x04; t <= 0x07; t++) vramHideMask[t] = 1;
      }

      hudCtx.clearRect(0, 0, W, H);
      for (const c of cursors) {
        this._drawSpiritFlame(hudCtx, (c.x + 6) * (W / vw), (c.y + 8) * (H / vh), 14 * (W / vw), now);
      }
      return {
        active: true,
        mode: 'submenu',
        label: sig === SIG_OPTIONS ? '游戏选项菜单' : '系统子菜单',
        hideBaseCanvas: false,
        transparentBg: false, // MUST stay false so Plane A Chinese menu text renders into framebuffer!
        keyBlueBg: true,      // Key out ONLY cobalt-blue Plane B wallpaper, keeping 100% of crisp Plane A Chinese text!
      };
    }

    return { active: false, mode: null, label: '', hideBaseCanvas: false, transparentBg: false };
  }

  _drawBgCover(ctx, img, W, H, tint) {
    ctx.clearRect(0, 0, W, H);
    if (img) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;
      const scale = Math.max(W / iw, H / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      ctx.drawImage(img, (W - dw) * 0.5, (H - dh) * 0.5, dw, dh);
    } else {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#0c152e');
      g.addColorStop(1, '#060a14');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    if (tint) {
      ctx.fillStyle = tint;
      ctx.fillRect(0, 0, W, H);
    }
  }

  _drawEmbers(ctx, W, H, now) {
    ctx.save();
    for (const e of this._embers) {
      const px = ((e.x + Math.sin(now * 0.0006 + e.y) * 2.5 + 100) % 100) * 0.01 * W;
      const py = ((e.y - now * e.spd * 0.12) % 100 + 100) % 100 * 0.01 * H;
      const alpha = 0.25 + 0.35 * Math.sin(now * 0.003 + e.x);
      ctx.globalAlpha = Math.max(0.05, alpha);
      ctx.fillStyle = e.hue;
      ctx.shadowColor = e.hue;
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.arc(px, py, e.r * (W / 1280), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawSpiritFlame(ctx, cx, cy, sz, now) {
    const flicker = 1 + 0.08 * Math.sin(now * 0.018);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(flicker, flicker);
    ctx.shadowColor = '#38e59b';
    ctx.shadowBlur = sz * 1.4;
    const g = ctx.createRadialGradient(0, sz * 0.1, sz * 0.1, 0, 0, sz);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.35, '#8affd4');
    g.addColorStop(0.7, '#22c997');
    g.addColorStop(1, 'rgba(34, 201, 151, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, -sz * 0.95);
    ctx.quadraticCurveTo(sz * 0.72, -sz * 0.1, sz * 0.52, sz * 0.48);
    ctx.quadraticCurveTo(0, sz * 0.85, -sz * 0.52, sz * 0.48);
    ctx.quadraticCurveTo(-sz * 0.72, -sz * 0.1, 0, -sz * 0.95);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  _renderTitleOverlay(ctx, W, H, now, hasMenu, selectedIdx) {
    ctx.clearRect(0, 0, W, H);
    const s = W / 1280;
    ctx.save();
    ctx.scale(s, s);
    const vW = 1280, vH = H / s;

    // 1. Crisp 2K Hand-Painted Calligraphy Game Logo!
    if (this.logoImg) {
      const lw = 860;
      const lh = lw * (this.logoImg.height / Math.max(1, this.logoImg.width));
      const lx = (vW - lw) * 0.5;
      const ly = hasMenu ? 74 : 96;
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
      ctx.shadowBlur = 28;
      ctx.shadowOffsetY = 8;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.logoImg, lx, ly, lw, lh);
      ctx.restore();

      // Sleek HD Remaster Gold Emblem Ribbon beneath logo
      const badgeY = ly + lh + 18;
      this._drawPillBadge(ctx, vW * 0.5, badgeY, 'HD REMASTER · 富坚漫画水彩典藏版');
    }

    // 2. Interactive Menu OR Press Start Prompt
    if (!hasMenu) {
      const pulse = 0.62 + 0.38 * Math.sin(now * 0.0055);
      ctx.save();
      ctx.globalAlpha = pulse;
      ctx.font = '900 34px "Microsoft YaHei", "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(56, 229, 155, 0.85)';
      ctx.shadowBlur = 20;
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(8, 14, 28, 0.95)';
      const txt = '按 ENTER / SPACE 开始游戏';
      ctx.strokeText(txt, vW * 0.5, vH * 0.72);
      const grad = ctx.createLinearGradient(0, vH * 0.72 - 18, 0, vH * 0.72 + 18);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.55, '#ffe58f');
      grad.addColorStop(1, '#4df0b5');
      ctx.fillStyle = grad;
      ctx.fillText(txt, vW * 0.5, vH * 0.72);
      ctx.restore();
    } else {
      const items = [
        { title: '开始游戏', sub: '进入暗黑武术会 · 挑战赛 / 练习 / 锦标赛' },
        { title: '游戏选项', sub: '难度设定 · 音效测试 · 按键与系统选项' },
      ];
      items.forEach((it, idx) => {
        const y = vH * 0.65 + idx * 96;
        this._drawMenuButton(ctx, vW * 0.5, y, 470, 74, it.title, it.sub, idx === selectedIdx, now);
      });
    }

    // 3. Clean Modern Footer
    ctx.save();
    ctx.font = '600 17px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(216, 228, 255, 0.72)';
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 8;
    ctx.fillText('© 富坚义博 / 集英社 · 原作 1994 TREASURE / SEGA · 全高清复刻版（按 H 随时切换画风 · 按 M 查看出招表）', vW * 0.5, vH - 36);
    ctx.restore();

    ctx.restore();
  }

  _renderModeSelectOverlay(ctx, W, H, now, selectedIdx) {
    ctx.clearRect(0, 0, W, H);
    const s = W / 1280;
    ctx.save();
    ctx.scale(s, s);
    const vW = 1280, vH = H / s;

    // Header Title
    ctx.save();
    ctx.font = '900 46px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(56, 229, 155, 0.55)';
    ctx.shadowBlur = 18;
    const hg = ctx.createLinearGradient(0, 90, 0, 145);
    hg.addColorStop(0, '#fff7cc');
    hg.addColorStop(1, '#f4b942');
    ctx.fillStyle = hg;
    ctx.fillText('选择游戏模式', vW * 0.5, 118);

    ctx.font = '600 18px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(195, 212, 245, 0.8)';
    ctx.shadowBlur = 6;
    ctx.fillText('使用 W / S 或方向键切换 · 按 ENTER / J 确认进入', vW * 0.5, 166);
    ctx.restore();

    const modes = [
      { title: '挑 战 赛', sub: '街机闯关模式 · 迎战暗黑武术会与魔界宿敌，冲击最终霸主' },
      { title: '练 习 比 赛', sub: '自由选人 1V1 / 2V2 / 4人大乱斗 · 自由切换场景与练招' },
      { title: '锦 标 赛', sub: '暗黑武术会 8 人淘汰晋级赛 · 车轮战角逐魔强统一战冠军' },
    ];
    modes.forEach((m, idx) => {
      const y = 310 + idx * 145;
      this._drawMenuButton(ctx, vW * 0.5, y, 680, 112, m.title, m.sub, idx === selectedIdx, now);
    });

    ctx.restore();
  }

  _renderVsEmblem(ctx, W, H, now) {
    ctx.clearRect(0, 0, W, H);
    const s = W / 1280;
    ctx.save();
    ctx.scale(s, s);
    const vW = 1280, vH = H / s;
    const pulse = 1 + 0.04 * Math.sin(now * 0.012);

    ctx.save();
    ctx.translate(vW * 0.5, vH * 0.46);
    ctx.scale(pulse, pulse);
    ctx.font = 'italic 900 118px "Impact", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(255, 180, 50, 0.9)';
    ctx.shadowBlur = 32;
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#120a18';
    ctx.strokeText('VS', 0, 0);
    const g = ctx.createLinearGradient(0, -56, 0, 56);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.4, '#ffe066');
    g.addColorStop(1, '#ff5e2b');
    ctx.fillStyle = g;
    ctx.fillText('VS', 0, 0);
    ctx.restore();

    ctx.restore();
  }

  _drawPillBadge(ctx, cx, cy, text) {
    ctx.save();
    ctx.font = '800 20px "Microsoft YaHei", sans-serif';
    const tw = ctx.measureText(text).width + 44;
    const h = 36;
    const x = cx - tw * 0.5;
    const y = cy - h * 0.5;
    const bg = ctx.createLinearGradient(x, y, x + tw, y);
    bg.addColorStop(0, 'rgba(18, 28, 52, 0.85)');
    bg.addColorStop(0.5, 'rgba(34, 48, 82, 0.92)');
    bg.addColorStop(1, 'rgba(18, 28, 52, 0.85)');
    ctx.fillStyle = bg;
    this._roundRect(ctx, x, y, tw, h, 18);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 207, 92, 0.72)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#ffe599';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + 1);
    ctx.restore();
  }

  _drawMenuButton(ctx, cx, cy, w, h, title, sub, active, now) {
    const x = cx - w * 0.5;
    const y = cy - h * 0.5;
    ctx.save();
    if (active) {
      ctx.shadowColor = 'rgba(56, 229, 155, 0.55)';
      ctx.shadowBlur = 24;
      const bg = ctx.createLinearGradient(x, y, x + w, y + h);
      bg.addColorStop(0, 'rgba(20, 74, 72, 0.92)');
      bg.addColorStop(0.5, 'rgba(25, 58, 108, 0.94)');
      bg.addColorStop(1, 'rgba(20, 74, 72, 0.92)');
      ctx.fillStyle = bg;
    } else {
      ctx.fillStyle = 'rgba(12, 18, 36, 0.72)';
    }
    this._roundRect(ctx, x, y, w, h, 14);
    ctx.fill();

    ctx.lineWidth = active ? 3 : 1.5;
    ctx.strokeStyle = active ? '#ffdc73' : 'rgba(120, 150, 210, 0.35)';
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${h > 90 ? 34 : 28}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    ctx.fillStyle = active ? '#fff8dc' : 'rgba(205, 216, 240, 0.72)';
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 8;
    ctx.fillText(title, cx, cy - (sub ? (h > 90 ? 15 : 11) : 0));

    if (sub) {
      ctx.font = `600 ${h > 90 ? 17 : 14}px "Microsoft YaHei", sans-serif`;
      ctx.fillStyle = active ? '#88f5d0' : 'rgba(155, 172, 208, 0.55)';
      ctx.shadowBlur = 4;
      ctx.fillText(sub, cx, cy + (h > 90 ? 24 : 18));
    }

    if (active) {
      this._drawSpiritFlame(ctx, x + 36, cy, 18, now);
      this._drawSpiritFlame(ctx, x + w - 36, cy, 18, now);
    }
    ctx.restore();
  }

  renderStageSelectOverlay(ctx, W, H, stageName) {
    ctx.clearRect(0, 0, W, H);
    const s = W / 1280;
    const now = performance.now();
    ctx.save();
    ctx.scale(s, s);
    const vW = 1280, vH = H / s;

    // Clean top & bottom cinema bars matching original MD Stage Select framing
    const barH = 64;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, vW, barH);
    ctx.fillRect(0, vH - barH, vW, barH);

    // Top crisp header prompt
    ctx.save();
    ctx.font = '900 32px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.92)';
    ctx.shadowBlur = 16;
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(8, 12, 24, 0.95)';
    const topTxt = '选择战斗场景 · 按键开始';
    ctx.strokeText(topTxt, vW * 0.5, 134);
    const tg = ctx.createLinearGradient(0, 114, 0, 154);
    tg.addColorStop(0, '#ffffff');
    tg.addColorStop(1, '#ffe599');
    ctx.fillStyle = tg;
    ctx.fillText(topTxt, vW * 0.5, 134);
    ctx.restore();

    // Center luxurious Stage Name Ribbon with animated left/right arrows
    const cy = vH * 0.52;
    const bw = 460, bh = 82;
    const bx = (vW - bw) * 0.5, by = cy - bh * 0.5;
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 24;
    const bg = ctx.createLinearGradient(bx, by, bx + bw, by + bh);
    bg.addColorStop(0, 'rgba(10, 18, 36, 0.82)');
    bg.addColorStop(0.5, 'rgba(20, 44, 72, 0.90)');
    bg.addColorStop(1, 'rgba(10, 18, 36, 0.82)');
    ctx.fillStyle = bg;
    this._roundRect(ctx, bx, by, bw, bh, 16);
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#ffdc73';
    ctx.stroke();

    // Stage Name
    ctx.font = '900 40px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(56, 229, 155, 0.65)';
    ctx.shadowBlur = 14;
    ctx.fillStyle = '#fff9e6';
    ctx.fillText(stageName || '战斗场地', vW * 0.5, cy + 2);

    // Subtle bouncing left/right switcher arrows
    const shift = Math.sin(now * 0.008) * 6;
    ctx.font = '900 30px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#5ef2b6';
    ctx.fillText('◀', bx + 38 - shift, cy + 2);
    ctx.fillText('▶', bx + bw - 38 + shift, cy + 2);
    ctx.restore();

    // Subtle hint inside bottom black bar
    ctx.save();
    ctx.font = '600 18px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(215, 228, 255, 0.85)';
    ctx.fillText('← / → 切换 2K 全高清战场  ·  按 J / ENTER 确认开战', vW * 0.5, vH - barH * 0.5);
    ctx.restore();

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
}
