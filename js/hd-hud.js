// 现代高清战斗 HUD、全 11 角色高清头像与实战动态演出渲染器
// 支持【富坚漫画水彩版 (manga)】与【1993 动画复刻版 (anime)】双画风头像即时切换！
// 直接读取 68000 内存实时血量 (+0x78/+0xB8)、灵力 (+0x7A/+0xBC)、角色编号、玩家/CPU 标识，
// 并自动追踪实战连击（COMBO）、重击低音冲击、灵力蓄满共鸣、高清 K.O.! 终结演出。

const FULL_CN_NAMES = [
  '幻海', '藏马', '桑原和真', '浦饭幽助', '飞影',
  '仙水忍', '阵', '树', '户愚吕兄', '酎', '户愚吕弟'
];
const CHAR_SLUGS = [
  'genkai', 'kurama', 'kuwabara', 'yusuke', 'hiei',
  'sensui', 'jin', 'itsuki', 'elder_toguro', 'chu', 'younger_toguro'
];
const SLOT_COLORS = ['#38e59b', '#ff5b7e', '#4aa8ff', '#ffc845'];

export class HDBattleHUD {
  constructor() {
    this.stylePortraits = {
      manga: new Map(), // cid -> HTMLImageElement (Final approved Togashi watercolor portraits!)
      anime: new Map(), // cid -> HTMLImageElement (Preserved 1993 anime portraits!)
    };
    this.styleMode = 'manga';
    this.mazokuYusuke = false;
    this.mazokuPortrait = null;
    this.enabled = true;
    this.fxOverlayEnabled = true;

    // Live combat state tracker for Combo / Heavy Hit / Spirit Max / KO cinematics
    this._prevState = new Map(); // slotIdx -> { cid, hp, spirit }
    this._combos = new Map();    // side ('left'|'right') -> { hits, damage, expiresAt, popAt }
    this._koAnim = null;         // { startMs, durationMs }
    this._spiritBanner = null;   // { side, startMs, durationMs }
    this._inBattleFrames = 0;
  }

  resetCombatTrackers() {
    this._prevState.clear();
    this._combos.clear();
    this._koAnim = null;
    this._spiritBanner = null;
    this._inBattleFrames = 0;
  }

  get loadedCount() {
    return this.stylePortraits[this.styleMode]?.size || this.stylePortraits.manga.size;
  }

  setStyle(mode) {
    if (mode === 'manga' || mode === 'anime') {
      this.styleMode = mode;
    }
  }

  async loadAssets() {
    const tasks = [];
    for (let cid = 0; cid < CHAR_SLUGS.length; cid++) {
      const slug = CHAR_SLUGS[cid];
      tasks.push(
        this._loadImg(`./assets/hd/portraits/${slug}.webp?v=yt_port_v2`)
          .then((img) => { this.stylePortraits.manga.set(cid, img); })
          .catch(() => {})
      );
      // Showcase web build: manga HD portraits only (zero 404s)
    }
    tasks.push(
      this._loadImg('./assets/hd/portraits/mazoku_yusuke.webp?v=mazoku_v1')
        .then((img) => { this.mazokuPortrait = img; })
        .catch(() => {})
    );
    await Promise.all(tasks);
    return this.loadedCount;
  }

  _loadImg(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = url;
    });
  }

  // Analyze frame-to-frame HP/Spirit transitions to emit audio/shake/cinematic events
  _trackCombatEvents(fighters, now) {
    const events = { heavyHit: 0, ko: false, spiritMax: false };
    this._inBattleFrames++;
    // Wait 6 frames after entering battle or loading state before emitting events
    const armed = this._inBattleFrames > 6;

    for (let i = 0; i < fighters.length; i++) {
      const f = fighters[i];
      const prev = this._prevState.get(i);
      if (armed && prev && prev.cid === f.cid) {
        const hpDrop = prev.hp - f.hp;
        if (hpDrop > 0 && hpDrop < 190) {
          // Victim at slot i took damage -> credit opposing side for combo display in 1v1
          if (fighters.length === 2) {
            const atkSide = i === 1 ? 'left' : 'right';
            const cur = this._combos.get(atkSide);
            if (cur && now < cur.expiresAt) {
              cur.hits += 1;
              cur.damage += hpDrop;
              cur.expiresAt = now + 1550;
              cur.popAt = now;
            } else {
              this._combos.set(atkSide, {
                hits: 1,
                damage: hpDrop,
                expiresAt: now + 1550,
                popAt: now,
              });
            }
          }
          if (hpDrop >= 24) {
            events.heavyHit = Math.max(events.heavyHit, Math.min(1.4, hpDrop / 36));
          }
        }
        // Detect KO transition (HP dropped from >0 to 0)
        if (prev.hp > 0 && f.hp === 0) {
          events.ko = true;
          this._koAnim = { startMs: now, durationMs: 2200 };
        }
        // Detect 1P Spirit reaching full (>=245 out of 255)
        if (i === 0 && !f.isCpu && prev.spirit < 245 && f.spirit >= 245) {
          events.spiritMax = true;
          this._spiritBanner = { startMs: now, durationMs: 1850 };
        }
      }
      this._prevState.set(i, { cid: f.cid, hp: f.hp, spirit: f.spirit });
    }
    return events;
  }

  // Render crisp 1280x896 virtual Battle HUD + live combat cinematics.
  // Returns { active: boolean, events: { heavyHit, ko, spiritMax } }
  render(ctx, fighters, inBattle) {
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    if (!inBattle || fighters.length < 2) {
      if (this._inBattleFrames > 0) this.resetCombatTrackers();
      return { active: false, events: { heavyHit: 0, ko: false, spiritMax: false } };
    }

    const now = performance.now();
    const events = this._trackCombatEvents(fighters, now);

    if (!this.enabled) {
      return { active: false, events };
    }

    const W = ctx.canvas.width;
    const s = W / 1280;
    ctx.save();
    ctx.scale(s, s);
    const virtualW = 1280;
    const virtualH = Math.round(ctx.canvas.height / s);
    const hudH = 192;

    const topGrad = ctx.createLinearGradient(0, 0, 0, hudH + 16);
    topGrad.addColorStop(0, 'rgba(7, 10, 20, 0.88)');
    topGrad.addColorStop(0.75, 'rgba(7, 10, 20, 0.52)');
    topGrad.addColorStop(1, 'rgba(7, 10, 20, 0)');
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, virtualW, hudH + 16);

    const n = fighters.length;
    if (n <= 2) {
      this._drawFighterPanel(ctx, fighters[0], 44, 24, 520, false, 0);
      this._drawFighterPanel(ctx, fighters[1], virtualW - 44 - 520, 24, 520, true, 1);

      ctx.save();
      ctx.font = '900 32px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(56, 229, 155, 0.7)';
      ctx.shadowBlur = 14;
      const vsGrad = ctx.createLinearGradient(virtualW / 2, 48, virtualW / 2, 92);
      vsGrad.addColorStop(0, '#fff4b8');
      vsGrad.addColorStop(1, '#ff9838');
      ctx.fillStyle = vsGrad;
      ctx.fillText('VS', virtualW / 2, 74);
      ctx.restore();
    } else {
      const gap = 16;
      const panelW = Math.floor((virtualW - 40 - gap * (n - 1)) / n);
      for (let i = 0; i < n; i++) {
        this._drawFighterPanel(ctx, fighters[i], 20 + i * (panelW + gap), 20, panelW, false, i, true);
      }
    }

    // Dynamic Battle Cinematics (Combo Counters, Spirit Max Callout, K.O.! Impact)
    if (this.fxOverlayEnabled) {
      this._drawCombos(ctx, now, virtualW);
      this._drawSpiritMaxBanner(ctx, now);
      this._drawKoSplash(ctx, now, virtualW, virtualH);
    }

    ctx.restore();
    return { active: true, events };
  }

  _drawCombos(ctx, now, virtualW) {
    for (const [side, c] of this._combos.entries()) {
      if (now > c.expiresAt) {
        this._combos.delete(side);
        continue;
      }
      if (c.hits < 2) continue;
      const remain = c.expiresAt - now;
      const alpha = remain < 320 ? Math.max(0, remain / 320) : 1;
      const popAge = now - c.popAt;
      const scale = popAge < 120 ? (1 + 0.28 * (1 - popAge / 120)) : 1;
      const isLeft = side === 'left';
      const cx = isLeft ? 136 : (virtualW - 136);
      const cy = 228;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(cx, cy);
      ctx.scale(scale, scale);
      ctx.textAlign = isLeft ? 'left' : 'right';
      ctx.textBaseline = 'middle';

      const anchorX = isLeft ? -84 : 84;
      // Number
      ctx.font = 'italic 900 54px "Microsoft YaHei", Impact, sans-serif';
      ctx.lineWidth = 8;
      ctx.strokeStyle = '#090e1c';
      ctx.shadowColor = c.hits >= 4 ? 'rgba(255, 196, 56, 0.85)' : 'rgba(56, 229, 155, 0.75)';
      ctx.shadowBlur = 16;
      const numStr = `${c.hits}`;
      ctx.strokeText(numStr, anchorX, 0);
      const grad = ctx.createLinearGradient(0, -28, 0, 28);
      grad.addColorStop(0, '#fffbe0');
      grad.addColorStop(0.55, c.hits >= 4 ? '#ffcf48' : '#58f2b8');
      grad.addColorStop(1, c.hits >= 4 ? '#ff6b2b' : '#2596ff');
      ctx.fillStyle = grad;
      ctx.fillText(numStr, anchorX, 0);

      // "连击 HITS" subtitle
      const tag = c.hits >= 5 ? '超绝连击 HITS!' : (c.hits >= 3 ? '华丽连击 HITS!' : '连击 HITS');
      ctx.font = 'italic 900 20px "Microsoft YaHei", sans-serif';
      ctx.lineWidth = 5;
      ctx.strokeText(tag, anchorX, 34);
      ctx.fillStyle = '#fff5d4';
      ctx.fillText(tag, anchorX, 34);
      ctx.restore();
    }
  }

  _drawSpiritMaxBanner(ctx, now) {
    if (!this._spiritBanner) return;
    const elapsed = now - this._spiritBanner.startMs;
    if (elapsed > this._spiritBanner.durationMs) {
      this._spiritBanner = null;
      return;
    }
    const t = elapsed / this._spiritBanner.durationMs;
    const alpha = t < 0.12 ? (t / 0.12) : (t > 0.78 ? Math.max(0, (1 - t) / 0.22) : 1);
    const slideX = t < 0.15 ? -24 * (1 - t / 0.15) : 0;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(48 + slideX, 174);
    ctx.fillStyle = 'rgba(10, 26, 38, 0.84)';
    ctx.strokeStyle = 'rgba(78, 245, 185, 0.85)';
    ctx.lineWidth = 2;
    this._roundRect(ctx, 0, 0, 268, 30, 15);
    ctx.fill();
    ctx.stroke();

    ctx.font = '800 15px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#fff5b8';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.shadowColor = 'rgba(56, 229, 155, 0.85)';
    ctx.shadowBlur = 8;
    ctx.fillText('⚡ 灵力蓄满 · 可发动超灵击！', 16, 16);
    ctx.restore();
  }

  _drawKoSplash(ctx, now, virtualW, virtualH) {
    if (!this._koAnim) return;
    const elapsed = now - this._koAnim.startMs;
    if (elapsed > this._koAnim.durationMs) {
      this._koAnim = null;
      return;
    }
    const t = elapsed / this._koAnim.durationMs;
    const alpha = t < 0.08 ? (t / 0.08) : (t > 0.72 ? Math.max(0, (1 - t) / 0.28) : 1);
    const scale = t < 0.14 ? (1.85 - 0.85 * (t / 0.14)) : (1 + 0.03 * Math.sin(elapsed * 0.018));

    ctx.save();
    ctx.globalAlpha = alpha;
    // Brief crimson-gold speedline flash band behind K.O.!
    const bandY = virtualH * 0.48;
    const bandGrad = ctx.createLinearGradient(0, bandY - 72, 0, bandY + 72);
    bandGrad.addColorStop(0, 'rgba(12, 16, 30, 0)');
    bandGrad.addColorStop(0.5, 'rgba(16, 10, 26, 0.72)');
    bandGrad.addColorStop(1, 'rgba(12, 16, 30, 0)');
    ctx.fillStyle = bandGrad;
    ctx.fillRect(0, bandY - 78, virtualW, 156);

    ctx.translate(virtualW / 2, bandY);
    ctx.scale(scale, scale);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.font = 'italic 900 132px "Microsoft YaHei", Impact, sans-serif';
    ctx.lineWidth = 18;
    ctx.strokeStyle = '#070a14';
    ctx.shadowColor = 'rgba(255, 92, 62, 0.92)';
    ctx.shadowBlur = 32;
    ctx.strokeText('K.O.!', 0, 0);

    const koGrad = ctx.createLinearGradient(0, -64, 0, 64);
    koGrad.addColorStop(0, '#fffce0');
    koGrad.addColorStop(0.48, '#ffcf48');
    koGrad.addColorStop(1, '#ff3d47');
    ctx.fillStyle = koGrad;
    ctx.fillText('K.O.!', 0, 0);

    ctx.font = '800 22px "Microsoft YaHei", sans-serif';
    ctx.lineWidth = 6;
    ctx.strokeText('胜负已分 · FINISH', 0, 66);
    ctx.fillStyle = '#ffe9a8';
    ctx.fillText('胜负已分 · FINISH', 0, 66);
    ctx.restore();
  }

  _drawFighterPanel(ctx, f, x, y, width, alignRight, slotIdx, compact = false) {
    const portSize = compact ? 96 : 128;
    const barGap = compact ? 10 : 16;
    const barW = width - portSize - barGap;
    const portX = alignRight ? (x + width - portSize) : x;
    const barX = alignRight ? x : (x + portSize + barGap);
    const accent = SLOT_COLORS[slotIdx % SLOT_COLORS.length];

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.75)';
    ctx.shadowBlur = 14;
    ctx.fillStyle = '#0e1424';
    this._roundRect(ctx, portX, y, portSize, portSize, 12);
    ctx.fill();
    ctx.restore();

    const isMazoku = (f.cid === 3 && this.mazokuYusuke && this.styleMode === 'manga');
    const activeMap = this.stylePortraits[this.styleMode];
    const img = (isMazoku && this.mazokuPortrait)
      ? this.mazokuPortrait
      : (activeMap?.get(f.cid) || this.stylePortraits.manga.get(f.cid));
    if (img) {
      ctx.save();
      this._roundRect(ctx, portX + 3, y + 3, portSize - 6, portSize - 6, 9);
      ctx.clip();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (alignRight) {
        ctx.translate(portX + portSize - 3, y + 3);
        ctx.scale(-1, 1);
        ctx.drawImage(img, 0, 0, portSize - 6, portSize - 6);
      } else {
        ctx.drawImage(img, portX + 3, y + 3, portSize - 6, portSize - 6);
      }
      ctx.restore();
    }

    ctx.save();
    const borderGrad = ctx.createLinearGradient(portX, y, portX, y + portSize);
    borderGrad.addColorStop(0, '#ffffff');
    borderGrad.addColorStop(0.5, accent);
    borderGrad.addColorStop(1, '#1a243d');
    ctx.strokeStyle = borderGrad;
    ctx.lineWidth = 3.5;
    this._roundRect(ctx, portX + 1.5, y + 1.5, portSize - 3, portSize - 3, 11);
    ctx.stroke();
    ctx.restore();

    const hpRatio = Math.max(0, Math.min(1, f.hp / 223));
    const trailRatio = Math.max(hpRatio, Math.min(1, f.hpDisplay / 223));
    const hpH = compact ? 24 : 30;
    const hpY = y + (compact ? 6 : 12);

    this._drawBar(ctx, barX, hpY, barW, hpH, hpRatio, trailRatio, alignRight,
      hpRatio < 0.25 ? ['#ff2e4c', '#ff7b3b'] : ['#ffe24a', '#ff7a1a'],
      'rgba(255, 50, 70, 0.85)', '体'
    );

    const spRatio = Math.max(0, Math.min(1, f.spirit / 255));
    const spH = compact ? 18 : 22;
    const spY = hpY + hpH + (compact ? 8 : 12);
    const spMax = spRatio >= 0.96;

    const spColors = isMazoku
      ? (spMax ? ['#ff98a8', '#d91636'] : (spRatio > 0.8 ? ['#ff5c78', '#990d28'] : ['#d9264a', '#52081a']))
      : (spMax ? ['#fff6b0', '#38e59b'] : (spRatio > 0.8 ? ['#80ffff', '#38a8ff'] : ['#3be2ff', '#1c64ff']));

    this._drawBar(ctx, barX, spY, barW, spH, spRatio, spRatio, alignRight,
      spColors,
      isMazoku ? 'rgba(220, 28, 60, 0.55)' : 'rgba(50, 140, 255, 0.45)', spMax ? (isMazoku ? '妖' : '满') : (isMazoku ? '妖' : '灵'), spMax
    );

    const nameY = spY + spH + (compact ? 24 : 32);
    const tag = f.isCpu ? 'CPU' : `${slotIdx + 1}P`;
    const name = isMazoku ? '魔人幽助' : (FULL_CN_NAMES[f.cid] || `角色${f.cid}`);

    ctx.save();
    ctx.font = `900 ${compact ? 16 : 22}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = alignRight ? 'right' : 'left';

    const tx = alignRight ? (barX + barW) : barX;
    ctx.fillStyle = accent;
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 6;
    ctx.fillText(tag, tx, nameY);

    const tagW = ctx.measureText(tag).width + (compact ? 8 : 12);
    ctx.fillStyle = '#ffffff';
    ctx.font = `800 ${compact ? 18 : 26}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    ctx.fillText(name, alignRight ? (tx - tagW) : (tx + tagW), nameY);
    ctx.restore();
  }

  _drawBar(ctx, x, y, w, h, ratio, trailRatio, alignRight, colors, trailColor, label, pulseGlow = false) {
    ctx.save();
    if (pulseGlow) {
      ctx.shadowColor = 'rgba(78, 245, 185, 0.85)';
      ctx.shadowBlur = 12 + 6 * Math.sin(performance.now() * 0.014);
    }
    ctx.fillStyle = 'rgba(10, 14, 26, 0.92)';
    this._roundRect(ctx, x, y, w, h, 6);
    ctx.fill();
    ctx.shadowBlur = 0;

    if (trailRatio > ratio) {
      const tw = Math.max(0, (w - 4) * trailRatio);
      ctx.fillStyle = trailColor;
      const tx = alignRight ? (x + w - 2 - tw) : (x + 2);
      this._roundRect(ctx, tx, y + 2, tw, h - 4, 4);
      ctx.fill();
    }

    const fw = Math.max(0, (w - 4) * ratio);
    if (fw > 1) {
      const fx = alignRight ? (x + w - 2 - fw) : (x + 2);
      const grad = ctx.createLinearGradient(x, y, x, y + h);
      grad.addColorStop(0, colors[0]);
      grad.addColorStop(1, colors[1]);
      ctx.fillStyle = grad;
      this._roundRect(ctx, fx, y + 2, fw, h - 4, 4);
      ctx.fill();

      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.fillRect(fx + 2, y + 3, Math.max(0, fw - 4), Math.max(2, (h - 4) * 0.32));
    }

    ctx.strokeStyle = 'rgba(215, 230, 255, 0.55)';
    ctx.lineWidth = 2;
    this._roundRect(ctx, x, y, w, h, 6);
    ctx.stroke();

    ctx.font = `900 ${Math.max(12, h - 8)}px "Microsoft YaHei", sans-serif`;
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.shadowColor = '#000';
    ctx.shadowBlur = 4;
    ctx.textBaseline = 'middle';
    ctx.textAlign = alignRight ? 'left' : 'right';
    ctx.fillText(label, alignRight ? (x + 8) : (x + w - 8), y + h / 2 + 1);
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
