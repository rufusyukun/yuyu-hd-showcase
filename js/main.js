import { AudioStreamer, AUDIO_MODES } from './audio.js?v=prod_v20';
import { AllCharsHDRenderer } from './hd-renderer.js?v=prod_v20';
import { HDStageRenderer } from './hd-stage.js?v=prod_v20';
import { HDBattleHUD } from './hd-hud.js?v=prod_v20';
import { HDFXUpscaler } from './hd-fx.js?v=prod_v20';
import { HDCharSelectRenderer } from './hd-charselect.js?v=prod_v20';
import { HDMenuRenderer } from './hd-menus.js?v=prod_v20';
import { CHARACTER_MOVELIST, SYSTEM_GUIDE } from './movelist.js?v=prod_v20';
import { SaveSlotStore, captureCompositeThumbnail } from './save-store.js?v=prod_v20';

const MD_BTN = {
  UP: 0x0001, DOWN: 0x0002, LEFT: 0x0004, RIGHT: 0x0008,
  B: 0x0010, C: 0x0020, A: 0x0040, START: 0x0080,
  Z: 0x0100, Y: 0x0200, X: 0x0400, MODE: 0x0800,
};

const ACTION_DEFS = [
  { key: 'UP',    label: '上 / 跳跃方向', bit: MD_BTN.UP,    def: 'KeyW' },
  { key: 'DOWN',  label: '下 / 蹲下',     bit: MD_BTN.DOWN,  def: 'KeyS' },
  { key: 'LEFT',  label: '左移动',        bit: MD_BTN.LEFT,  def: 'KeyA' },
  { key: 'RIGHT', label: '右移动',        bit: MD_BTN.RIGHT, def: 'KeyD' },
  { key: 'A',     label: '轻拳 (A)',      bit: MD_BTN.A,     def: 'KeyJ' },
  { key: 'B',     label: '轻脚 / 防御 (B)', bit: MD_BTN.B,   def: 'KeyK' },
  { key: 'C',     label: '跳跃 (C)',      bit: MD_BTN.C,     def: 'KeyL' },
  { key: 'X',     label: '重拳 (X)',      bit: MD_BTN.X,     def: 'KeyU' },
  { key: 'Y',     label: '重脚 (Y)',      bit: MD_BTN.Y,     def: 'KeyI' },
  { key: 'Z',     label: '前后换线 (Z)',  bit: MD_BTN.Z,     def: 'KeyO' },
  { key: 'START', label: '开始 / 确认',   bit: MD_BTN.START, def: 'Enter' },
];

const EXTRA_ALT_KEYS = {
  ArrowUp: MD_BTN.UP, ArrowDown: MD_BTN.DOWN, ArrowLeft: MD_BTN.LEFT, ArrowRight: MD_BTN.RIGHT,
  Space: MD_BTN.START, ShiftLeft: MD_BTN.MODE, ShiftRight: MD_BTN.MODE,
};

function loadSavedBindings() {
  const bindings = {};
  ACTION_DEFS.forEach(a => { bindings[a.key] = a.def; });
  try {
    const raw = localStorage.getItem('yuyu_hd_keymap_v1');
    if (raw) Object.assign(bindings, JSON.parse(raw));
  } catch {}
  return bindings;
}

function loadVideoPrefs() {
  const def = {
    style: 'manga',
    aspect: 'classic',
    filter: 'none',
    bloom: 72,
    combatFx: true,
    screenShake: true,
  };
  try {
    const raw = localStorage.getItem('yuyu_hd_video_v1');
    if (raw) return { ...def, ...JSON.parse(raw) };
  } catch {}
  return def;
}

const videoPrefs = loadVideoPrefs();
function saveVideoPrefs() {
  try { localStorage.setItem('yuyu_hd_video_v1', JSON.stringify(videoPrefs)); } catch {}
}

let userBindings = loadSavedBindings();
let keyToBit = {};
function rebuildKeyMap() {
  keyToBit = { ...EXTRA_ALT_KEYS };
  for (const a of ACTION_DEFS) {
    const code = userBindings[a.key] || a.def;
    keyToBit[code] = a.bit;
  }
}
rebuildKeyMap();

function prettyKey(code) {
  return String(code).replace(/^Key/, '').replace(/^Digit/, '').replace(/^Arrow/, '方向');
}

const STYLE_CYCLE = ['manga', 'raw'];
const STYLE_LABELS = {
  manga: '富坚漫画水彩版',
  anime: '1993 动画复刻版',
  raw:   '1994 原版像素',
};

// DOM References
const stageCanvas = document.getElementById('stage-canvas');
const stageCtx    = stageCanvas.getContext('2d');
const baseCanvas  = document.getElementById('base-canvas');
const baseCtx     = baseCanvas.getContext('2d', { alpha: true });
const hdCanvas    = document.getElementById('hd-canvas');
const hdCtx       = hdCanvas.getContext('2d');
const hudCanvas   = document.getElementById('hud-canvas');
const hudCtx      = hudCanvas.getContext('2d');

const statusEl       = document.getElementById('status-text');
const hdBadgeEl      = document.getElementById('hd-badge');
const btnStyleManga  = document.getElementById('btn-style-manga');
const btnStyleAnime  = document.getElementById('btn-style-anime');
const btnStyleRaw    = document.getElementById('btn-style-raw');
const btnQuickBattle = document.getElementById('btn-quick-battle');
const btnMazoku      = document.getElementById('btn-mazoku');
const btnTopReset    = document.getElementById('btn-top-reset');
const btnTogglePad   = document.getElementById('btn-toggle-pad');
const btnPadReset    = document.getElementById('btn-pad-reset');
const btnPadBattle   = document.getElementById('btn-pad-battle');
const dpadRingEl     = document.getElementById('dpad-ring');
const dpadPuckEl     = document.getElementById('dpad-puck');
const btnMoves       = document.getElementById('btn-moves');
const btnSettings    = document.getElementById('btn-settings');
const btnMute        = document.getElementById('btn-mute');
const btnFullscreen  = document.getElementById('btn-fullscreen');
const brandHome      = document.getElementById('brand-home');
const viewportEl     = document.getElementById('viewport');
const screenFilterEl = document.getElementById('screen-filter');
const toastEl        = document.getElementById('toast');

const chkChars       = document.getElementById('chk-chars');
const chkStage       = document.getElementById('chk-stage');
const chkHud         = document.getElementById('chk-hud');
const chkDebug       = document.getElementById('chk-debug');
const chkCombatFx    = document.getElementById('chk-combat-fx');
const chkScreenShake = document.getElementById('chk-screen-shake');
const rngBloom       = document.getElementById('rng-bloom');
const valBloom       = document.getElementById('val-bloom');
const rngVolume      = document.getElementById('rng-volume');
const valVolume      = document.getElementById('val-volume');
const chkHdSfx       = document.getElementById('chk-hd-sfx');

const drawerMoves   = document.getElementById('drawer-moves');
const modalSettings = document.getElementById('modal-settings');
const movesRosterEl = document.getElementById('moves-roster');
const movesDetailEl = document.getElementById('moves-detail');
const saveSlotsEl   = document.getElementById('save-slots-list');
const keyGridEl     = document.getElementById('key-grid');
const gamepadStatEl = document.getElementById('gamepad-status');

// Engines
const audio        = new AudioStreamer(48000);
const saveStore    = new SaveSlotStore(5);
const charsHD      = new AllCharsHDRenderer();
const stageHD      = new HDStageRenderer();
const hudHD        = new HDBattleHUD();
const fxUpscaler   = new HDFXUpscaler();
const charSelectHD = new HDCharSelectRenderer();
const menuHD       = new HDMenuRenderer();

let mod = null;
let running = false;
let pausedByUI = false;
let styleMode = 'manga';
let padStateP1 = 0;
let touchDpadMask = 0;
let touchBtnsMask = 0;
let touchPadP1 = 0;
let dpadPointerId = null;
const activeTouchBtns = new Map(); // pointerId -> { el, bit }
let latchedPadP1 = 0;
let latchFramesLeft = 0;
let pressedKeys = new Set();
let listeningActionKey = null;
let activeP1Cid = 3;
let currentLocLabel = '主标题';

// Screen shake state for heavy hits & KOs
let shakeUntilMs = 0;
let shakeAmp = 0;

let offscreen = null;
let offCtx = null;
let offImgData = null;

let quickBattleStateBytes = null;
let arenaBattleStateBytes = null;
let vsScreenStateBytes    = null;
let vs2v2StateBytes       = null;
let charSelectStateBytes  = null;
let stageSelectStateBytes = null;

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2300);
}

function triggerScreenShake(amp = 6, durationMs = 130) {
  if (!videoPrefs.screenShake) return;
  const now = performance.now();
  shakeAmp = Math.max(shakeAmp, amp);
  shakeUntilMs = Math.max(shakeUntilMs, now + durationMs);
}

function applyScreenShakeFrame(now) {
  if (now < shakeUntilMs && shakeAmp > 0.2) {
    const remain = (shakeUntilMs - now) / 140;
    const mag = shakeAmp * Math.min(1, remain);
    const dx = ((Math.random() * 2 - 1) * mag).toFixed(1);
    const dy = ((Math.random() * 2 - 1) * mag * 0.7).toFixed(1);
    viewportEl.style.transform = `translate(${dx}px, ${dy}px)`;
  } else if (viewportEl.style.transform) {
    viewportEl.style.transform = '';
    shakeAmp = 0;
  }
}

function setStyleMode(mode, notify = false) {
  if (!STYLE_CYCLE.includes(mode)) return;
  styleMode = mode;
  videoPrefs.style = mode;
  saveVideoPrefs();
  if (mode !== 'raw') {
    charsHD.setStyle(mode);
    stageHD.setStyle(mode);
    hudHD.setStyle(mode);
  }
  applyHDToggles();
  if (notify) {
    audio.playUiClick(720);
    showToast(`已切换画风：${STYLE_LABELS[mode]}`);
  }
}

function cycleStyleMode() {
  const idx = STYLE_CYCLE.indexOf(styleMode);
  setStyleMode(STYLE_CYCLE[(idx + 1) % STYLE_CYCLE.length], true);
}

let mazokuActive = false;
async function setMazokuMode(enabled, notify = false) {
  mazokuActive = !!enabled;
  if (mazokuActive && styleMode !== 'manga') {
    setStyleMode('manga', false);
  }
  charsHD.setMazokuYusuke(mazokuActive);
  hudHD.mazokuYusuke = mazokuActive;
  if (btnMazoku) {
    btnMazoku.classList.toggle('active', mazokuActive);
    btnMazoku.innerHTML = mazokuActive
      ? '🔥 魔人幽助 ON <span class="k-hint">T</span>'
      : '😈 魔人幽助 <span class="k-hint">T</span>';
  }
  if (mazokuActive) {
    if (notify) {
      audio.playHeavyImpact(1.1);
      triggerScreenShake(5.5, 160);
      showToast('🔥 魔族大隔世觉醒！已切换为【魔人幽助 · 黑红魔光丸】');
    }
    await charsHD.ensureMazokuLoaded();
  } else if (notify) {
    audio.playUiClick(620);
    showToast('已还原为【浦饭幽助 · 普通形态】');
  }
  if (drawerMoves.classList.contains('open')) renderMoveList(selectedMoveCid);
}

function applyVideoPrefsToUI() {
  // Bloom
  rngBloom.value = String(videoPrefs.bloom);
  valBloom.textContent = `${videoPrefs.bloom}%`;
  fxUpscaler.bloomStrength = videoPrefs.bloom / 100;

  // Screen filter
  screenFilterEl.className = videoPrefs.filter === 'crt'
    ? 'filter-crt'
    : (videoPrefs.filter === 'paper' ? 'filter-paper' : '');
  document.querySelectorAll('.filter-opt').forEach(b => {
    b.classList.toggle('active-opt', b.dataset.filter === videoPrefs.filter);
  });

  // Aspect ratio
  viewportEl.classList.toggle('wide-16x9', videoPrefs.aspect === 'wide');
  document.querySelectorAll('.aspect-opt').forEach(b => {
    b.classList.toggle('active-opt', b.dataset.aspect === videoPrefs.aspect);
  });

  // Combat cinematics & shake
  chkCombatFx.checked = !!videoPrefs.combatFx;
  chkScreenShake.checked = !!videoPrefs.screenShake;
  hudHD.fxOverlayEnabled = !!videoPrefs.combatFx;
}

function applyAudioPrefsToUI() {
  const pct = Math.round(audio.volume * 100);
  rngVolume.value = String(pct);
  valVolume.textContent = `${pct}%`;
  chkHdSfx.checked = audio.hdSfxEnabled;
  document.querySelectorAll('.audio-mode-opt').forEach(b => {
    b.classList.toggle('active-opt', b.dataset.audioMode === audio.mode);
  });
}

function applyHDToggles() {
  const isHD = styleMode !== 'raw';
  charsHD.enabled = isHD && chkChars.checked;
  charsHD.bustsEnabled = isHD && chkHud.checked;
  stageHD.enabled = isHD && chkStage.checked;
  hudHD.enabled = isHD && chkHud.checked;
  charsHD.showDebug = chkDebug.checked;

  if (!stageHD.enabled) stageCtx.clearRect(0, 0, stageCanvas.width, stageCanvas.height);
  if (!charsHD.enabled && !charsHD.bustsEnabled) hdCtx.clearRect(0, 0, hdCanvas.width, hdCanvas.height);
  if (!hudHD.enabled) hudCtx.clearRect(0, 0, hudCanvas.width, hudCanvas.height);

  if (mod) {
    charsHD.syncVdpHideMask(mod);
    if (!charsHD.enabled && !charsHD.bustsEnabled) {
      const vramHidePtr = mod._gpgx_get_hd_hide_vram_ptr();
      mod.HEAPU8.subarray(vramHidePtr, vramHidePtr + 2048).fill(0);
    }
    if (!stageHD.enabled) mod._gpgx_set_hd_bg_transparent(0);
    if (!hudHD.enabled) mod._gpgx_set_hd_hide_top_lines(0);
  }
  updateHDBadge();
}

function updateHDBadge() {
  btnStyleManga.className = 'style-btn' + (styleMode === 'manga' ? ' active-manga' : '');
  if (btnStyleAnime) btnStyleAnime.className = 'style-btn';
  btnStyleRaw.className   = 'style-btn' + (styleMode === 'raw'   ? ' active-raw'   : '');

  if (styleMode === 'manga') {
    hdBadgeEl.textContent = `富坚漫画水彩版 · ${charsHD.loadedChars}/11角色 · ${stageHD.loadedCount}/8场景`;
    hdBadgeEl.className = 'badge badge-manga';
  } else if (styleMode === 'anime') {
    hdBadgeEl.textContent = `1993 动画复刻版 · ${charsHD.loadedChars}/11角色 · ${stageHD.loadedCount}/8场景`;
    hdBadgeEl.className = 'badge badge-anime';
  } else {
    hdBadgeEl.textContent = '1994 世嘉 MD 原版像素';
    hdBadgeEl.className = 'badge badge-raw';
  }
}

// =========================================================================
// Move List Drawer & Settings Modal UI Builders
// =========================================================================
let selectedMoveCid = 3;
function renderMoveList(focusCid = selectedMoveCid) {
  selectedMoveCid = focusCid;
  movesRosterEl.innerHTML = '';
  for (const ch of CHARACTER_MOVELIST) {
    const isMaz = (ch.cid === 3 && mazokuActive);
    const portSlug = isMaz ? 'mazoku_yusuke' : ch.slug;
    const dispName = isMaz ? '魔人幽助' : ch.name;
    const btn = document.createElement('button');
    btn.className = 'roster-tab' + (ch.cid === selectedMoveCid ? ' active' : '');
    btn.innerHTML = `
      <img src="./assets/hd/portraits/${portSlug}.webp?v=mazoku_v1" alt="${dispName}" />
      <div>
        <div class="rt-name">${dispName}</div>
        <div class="rt-tag">${ch.cid === activeP1Cid ? '当前出战' : (isMaz ? '魔族觉醒' : '100% HD')}</div>
      </div>`;
    btn.addEventListener('click', () => { audio.playUiClick(580); renderMoveList(ch.cid); });
    movesRosterEl.appendChild(btn);
  }

  const cur = CHARACTER_MOVELIST.find(c => c.cid === selectedMoveCid) || CHARACTER_MOVELIST[0];
  const curIsMaz = (cur.cid === 3 && mazokuActive);
  const curPortSlug = curIsMaz ? 'mazoku_yusuke' : cur.slug;
  const curDispName = curIsMaz ? '魔人幽助（魔族大隔世觉醒）' : cur.name;
  const curTitle    = curIsMaz ? '雷禅血脉完全觉醒 · 及小腿长发动态打击 · 黑红妖气魔光丸' : cur.title;
  const movesHtml = cur.moves.map(m => `
    <div class="move-item ${m.type === '超灵击' ? 'super' : ''}">
      <div class="move-top">
        <span class="move-name"><span class="move-type">${m.type}</span>${curIsMaz ? m.name.replace(/灵丸/g, '黑红魔光丸') : m.name}</span>
        <span class="move-cmd">${m.cmd}</span>
      </div>
      <div class="move-desc">${m.desc}</div>
    </div>
  `).join('');

  const sysHtml = SYSTEM_GUIDE.map(s => `
    <div class="move-item">
      <div class="move-top">
        <span class="move-name"><span class="move-type">通用系统</span>${s.name}</span>
        <span class="move-cmd">${s.cmd}</span>
      </div>
      <div class="move-desc">${s.desc}</div>
    </div>
  `).join('');

  movesDetailEl.innerHTML = `
    <div class="char-banner">
      <img src="./assets/hd/portraits/${curPortSlug}.webp?v=mazoku_v1" alt="${curDispName}" />
      <div>
        <h3>${curDispName}</h3>
        <p>${curTitle}</p>
      </div>
    </div>
    ${movesHtml}
    <h4 style="color:#ffcf5c;margin-top:6px;font-size:13.5px;">⚡ 魔强统一战 · 核心通用战斗机制</h4>
    ${sysHtml}
  `;
}

function renderSaveSlots() {
  saveSlotsEl.innerHTML = '';
  for (let idx = 0; idx < saveStore.slotCount; idx++) {
    const slot = saveStore.get(idx);
    const row = document.createElement('div');
    row.className = 'slot-row';
    const thumbHtml = slot?.thumb
      ? `<img class="slot-thumb" src="${slot.thumb}" alt="存档预览" />`
      : `<div class="slot-thumb">空槽位</div>`;
    row.innerHTML = `
      <div class="slot-left">
        ${thumbHtml}
        <div class="slot-info">
          <b>存档槽 ${idx + 1}${idx === 0 ? ' (F5/F8)' : ''}</b>
          <span class="slot-title">${slot ? slot.title : '等待保存游戏进度'}</span>
          <small>${slot ? `已永久存盘 · ${slot.time}` : '支持实时截图与本地硬盘持久保存'}</small>
        </div>
      </div>
      <div class="slot-btns">
        <button class="nav-btn" data-save="${idx}">💾 存档</button>
        <button class="nav-btn primary" data-load="${idx}" ${slot?.bytes ? '' : 'disabled'}>📂 读档</button>
        <button class="nav-btn danger" data-del="${idx}" ${slot ? '' : 'disabled'} title="删除该槽位存档">🗑️</button>
      </div>`;
    saveSlotsEl.appendChild(row);
  }
  saveSlotsEl.querySelectorAll('[data-save]').forEach(b => {
    b.addEventListener('click', async () => { await saveState(+b.dataset.save); renderSaveSlots(); });
  });
  saveSlotsEl.querySelectorAll('[data-load]').forEach(b => {
    b.addEventListener('click', () => {
      const s = saveStore.get(+b.dataset.load);
      if (s?.bytes) { loadState(s.bytes, +b.dataset.load); closeAllModals(); }
    });
  });
  saveSlotsEl.querySelectorAll('[data-del]').forEach(b => {
    b.addEventListener('click', async () => {
      const idx = +b.dataset.del;
      await saveStore.remove(idx);
      audio.playUiClick(420);
      renderSaveSlots();
      showToast(`已清空 存档槽 ${idx + 1}`);
    });
  });
}

function renderKeyBindings() {
  keyGridEl.innerHTML = '';
  for (const a of ACTION_DEFS) {
    const row = document.createElement('div');
    row.className = 'key-row';
    const isListening = listeningActionKey === a.key;
    row.innerHTML = `
      <span>${a.label}</span>
      <button class="rebind-btn ${isListening ? 'listening' : ''}" data-act="${a.key}">
        ${isListening ? '请按键...' : prettyKey(userBindings[a.key] || a.def)}
      </button>`;
    keyGridEl.appendChild(row);
  }
  keyGridEl.querySelectorAll('.rebind-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      listeningActionKey = btn.dataset.act;
      audio.playUiClick(620);
      renderKeyBindings();
    });
  });
}

function recomputeTouchPad() {
  let bm = 0;
  for (const entry of activeTouchBtns.values()) bm |= entry.bit;
  touchBtnsMask = bm;
  touchPadP1 = touchDpadMask | touchBtnsMask;
}

function resetDpadVisual() {
  touchDpadMask = 0;
  dpadPointerId = null;
  if (dpadPuckEl) {
    dpadPuckEl.style.transform = 'translate(0px, 0px)';
    dpadPuckEl.classList.remove('active');
  }
  if (dpadRingEl) {
    dpadRingEl.querySelectorAll('.dpad-dir').forEach(el => el.classList.remove('active'));
  }
  recomputeTouchPad();
}

function clearAllInputs() {
  pressedKeys.clear();
  padStateP1 = 0;
  latchedPadP1 = 0;
  latchFramesLeft = 0;
  for (const entry of activeTouchBtns.values()) entry.el.classList.remove('pressed');
  activeTouchBtns.clear();
  resetDpadVisual();
}

function openModal(el) {
  audio.init();
  audio.flushBuffer();
  audio.playUiClick(680);
  // Exit viewport fullscreen so body-level modals are always cleanly visible!
  if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
  }
  closeAllModals(false);
  el.classList.add('open');
  pausedByUI = true;
  clearAllInputs();
  if (el === drawerMoves) renderMoveList(activeP1Cid);
  if (el === modalSettings) {
    renderSaveSlots();
    renderKeyBindings();
    applyAudioPrefsToUI();
    applyVideoPrefsToUI();
  }
}

function closeAllModals(resume = true) {
  drawerMoves.classList.remove('open');
  modalSettings.classList.remove('open');
  listeningActionKey = null;
  if (resume) pausedByUI = false;
}

document.querySelectorAll('[data-close]').forEach(btn => {
  btn.addEventListener('click', () => { audio.playUiClick(520); closeAllModals(); });
});
[drawerMoves, modalSettings].forEach(ov => {
  ov.addEventListener('click', (e) => { if (e.target === ov) closeAllModals(); });
});

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    audio.playUiClick(600);
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.tab).classList.add('active');
  });
});

document.getElementById('btn-reset-keys').addEventListener('click', () => {
  ACTION_DEFS.forEach(a => { userBindings[a.key] = a.def; });
  localStorage.removeItem('yuyu_hd_keymap_v1');
  listeningActionKey = null;
  rebuildKeyMap();
  renderKeyBindings();
  audio.playUiClick(660);
  showToast('已恢复默认键盘键位');
});

// Audio UI bindings
document.querySelectorAll('.audio-mode-opt').forEach(btn => {
  btn.addEventListener('click', () => {
    audio.init();
    const m = btn.dataset.audioMode;
    audio.setMode(m);
    applyAudioPrefsToUI();
    audio.playUiClick(740);
    showToast(`音质已切换：${AUDIO_MODES[m]}`);
  });
});
rngVolume.addEventListener('input', () => {
  audio.init();
  const v = +rngVolume.value;
  audio.setVolume(v / 100);
  valVolume.textContent = `${v}%`;
  if (audio.muted && v > 0) {
    audio.setMuted(false);
    btnMute.textContent = '🔊';
  }
});
chkHdSfx.addEventListener('change', () => {
  audio.init();
  audio.setHdSfxEnabled(chkHdSfx.checked);
  if (chkHdSfx.checked) audio.playUiClick(780);
  showToast(chkHdSfx.checked ? '已开启高清实战互动音效' : '已关闭实战互动音效');
});

// Video UI bindings
rngBloom.addEventListener('input', () => {
  const v = +rngBloom.value;
  videoPrefs.bloom = v;
  fxUpscaler.bloomStrength = v / 100;
  valBloom.textContent = `${v}%`;
  saveVideoPrefs();
});

document.querySelectorAll('.filter-opt').forEach(btn => {
  btn.addEventListener('click', () => {
    videoPrefs.filter = btn.dataset.filter;
    saveVideoPrefs();
    applyVideoPrefsToUI();
    audio.playUiClick(650);
    showToast(`画面滤镜：${btn.textContent.trim()}`);
  });
});

document.querySelectorAll('.aspect-opt').forEach(btn => {
  btn.addEventListener('click', () => {
    videoPrefs.aspect = btn.dataset.aspect;
    saveVideoPrefs();
    applyVideoPrefsToUI();
    audio.playUiClick(690);
    showToast(`画面比例：${btn.textContent.trim()}`);
  });
});

chkCombatFx.addEventListener('change', () => {
  videoPrefs.combatFx = chkCombatFx.checked;
  hudHD.fxOverlayEnabled = videoPrefs.combatFx;
  saveVideoPrefs();
});

chkScreenShake.addEventListener('change', () => {
  videoPrefs.screenShake = chkScreenShake.checked;
  saveVideoPrefs();
});

// =========================================================================
// Gamepad & Keyboard Input
// =========================================================================
function pollGamepad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  const gp = pads[0];
  if (!gp) return 0;
  let m = 0;
  const axX = gp.axes[0] || 0, axY = gp.axes[1] || 0;
  if (axY < -0.4 || gp.buttons[12]?.pressed) m |= MD_BTN.UP;
  if (axY > 0.4  || gp.buttons[13]?.pressed) m |= MD_BTN.DOWN;
  if (axX < -0.4 || gp.buttons[14]?.pressed) m |= MD_BTN.LEFT;
  if (axX > 0.4  || gp.buttons[15]?.pressed) m |= MD_BTN.RIGHT;
  if (gp.buttons[2]?.pressed) m |= MD_BTN.A;
  if (gp.buttons[0]?.pressed) m |= MD_BTN.B;
  if (gp.buttons[1]?.pressed) m |= MD_BTN.C;
  if (gp.buttons[3]?.pressed) m |= MD_BTN.X;
  if (gp.buttons[4]?.pressed) m |= MD_BTN.Y;
  if (gp.buttons[5]?.pressed) m |= MD_BTN.Z;
  if (gp.buttons[9]?.pressed) m |= MD_BTN.START;
  if (gp.buttons[8]?.pressed) m |= MD_BTN.MODE;
  return m;
}

window.addEventListener('gamepadconnected', (e) => {
  if (gamepadStatEl) gamepadStatEl.textContent = `🎮 已连接手柄：${e.gamepad.id}`;
  showToast('已连接手柄，可直接畅玩！');
});

function recomputeKeyPad() {
  let m = 0;
  for (const code of pressedKeys) if (keyToBit[code]) m |= keyToBit[code];
  padStateP1 = m;
}

window.addEventListener('blur', clearAllInputs);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearAllInputs();
});

window.addEventListener('keydown', (e) => {
  audio.init();

  if (listeningActionKey) {
    e.preventDefault();
    if (e.repeat) return;
    if (e.code !== 'Escape') {
      userBindings[listeningActionKey] = e.code;
      try { localStorage.setItem('yuyu_hd_keymap_v1', JSON.stringify(userBindings)); } catch {}
      rebuildKeyMap();
      audio.playUiClick(740);
      showToast(`已绑定按键：${prettyKey(e.code)}`);
    }
    listeningActionKey = null;
    renderKeyBindings();
    return;
  }

  if (e.code === 'Escape') {
    e.preventDefault();
    if (e.repeat) return;
    if (drawerMoves.classList.contains('open') || modalSettings.classList.contains('open')) closeAllModals();
    else openModal(modalSettings);
    return;
  }
  if (e.code === 'KeyM') {
    e.preventDefault();
    if (e.repeat) return;
    if (drawerMoves.classList.contains('open')) closeAllModals();
    else openModal(drawerMoves);
    return;
  }
  if (pausedByUI) return;

  if (e.code === 'KeyH') { if (!e.repeat) cycleStyleMode(); return; }
  if (e.code === 'KeyT') { if (!e.repeat) setMazokuMode(!mazokuActive, true); return; }
  if (e.code === 'F5') { e.preventDefault(); if (!e.repeat) saveState(0); return; }
  if (e.code === 'F8') {
    e.preventDefault();
    if (e.repeat) return;
    const s = saveStore.get(0);
    loadState(s?.bytes || null, 0);
    return;
  }

  if (keyToBit[e.code]) {
    e.preventDefault();
    pressedKeys.add(e.code);
    if (!e.repeat) {
      latchedPadP1 |= keyToBit[e.code];
      latchFramesLeft = 4;
    }
    recomputeKeyPad();
  }
});

window.addEventListener('keyup', (e) => {
  if (keyToBit[e.code]) { e.preventDefault(); pressedKeys.delete(e.code); recomputeKeyPad(); }
});

// =========================================================================
// Persistent Save / Load / Quick Jumps
// =========================================================================
async function saveState(slotIdx = 0) {
  if (!mod) return;
  const sz = mod._gpgx_save_state();
  const ptr = mod._gpgx_get_state_ptr();
  const bytes = new Uint8Array(mod.HEAPU8.subarray(ptr, ptr + sz));
  const thumb = captureCompositeThumbnail([stageCanvas, baseCanvas, hdCanvas, hudCanvas]);
  const rec = await saveStore.put(slotIdx, bytes, {
    title: currentLocLabel || '游戏中',
    thumb,
  });
  audio.playSaveChime(false);
  showToast(`已永久存入 存档槽 ${slotIdx + 1} (${rec?.time || ''})`);
}

function loadState(bytes, slotIdx = null) {
  if (!mod || !bytes) {
    if (slotIdx !== null) showToast(`存档槽 ${slotIdx + 1} 暂无存档`);
    return;
  }
  const ptr = mod._gpgx_get_state_ptr();
  mod.HEAPU8.set(bytes, ptr);
  mod._gpgx_load_state();
  audio.flushBuffer();
  charsHD.resetTemporalState();
  charSelectHD.resetSession();
  hudHD.resetCombatTrackers();
  applyHDToggles();
  if (slotIdx !== null) {
    audio.playSaveChime(true);
    showToast(`已读取 存档槽 ${slotIdx + 1}`);
  }
}

// Top Bar & Modal Button Wiring
btnStyleManga.addEventListener('click', (e) => { e.currentTarget.blur(); audio.init(); setStyleMode('manga', true); });
if (btnStyleAnime) btnStyleAnime.addEventListener('click', (e) => { e.currentTarget.blur(); audio.init(); setStyleMode('manga', true); });
btnStyleRaw.addEventListener('click',   (e) => { e.currentTarget.blur(); audio.init(); setStyleMode('raw', true); });
chkChars.addEventListener('change', () => applyHDToggles());
chkStage.addEventListener('change', () => applyHDToggles());
chkHud.addEventListener('change',   () => applyHDToggles());
chkDebug.addEventListener('change', () => applyHDToggles());

function resetGame(msg = '🔄 游戏已复位，返回主标题') {
  audio.init();
  if (!mod) return;
  mod._gpgx_reset();
  audio.flushBuffer();
  clearAllInputs();
  charsHD.resetTemporalState();
  charSelectHD.resetSession();
  hudHD.resetCombatTrackers();
  applyHDToggles();
  closeAllModals();
  audio.playUiClick(600);
  showToast(msg);
}

function quickJumpBattle() {
  audio.init();
  const st = arenaBattleStateBytes || quickBattleStateBytes;
  if (st) {
    loadState(st);
    closeAllModals();
    audio.playUiClick(760);
    showToast('已直达：暗黑武术会高清实战');
  }
}

btnQuickBattle.addEventListener('click', (e) => {
  e.currentTarget.blur();
  quickJumpBattle();
});
if (btnMazoku) {
  btnMazoku.addEventListener('click', (e) => {
    e.currentTarget.blur();
    audio.init();
    setMazokuMode(!mazokuActive, true);
  });
}
if (btnTopReset) {
  btnTopReset.addEventListener('click', (e) => {
    e.currentTarget.blur();
    resetGame('🔄 游戏已复位，返回主标题');
  });
}
if (btnPadReset) {
  btnPadReset.addEventListener('click', (e) => {
    e.preventDefault();
    resetGame('🔄 游戏已复位，返回主标题');
  });
}
if (btnPadBattle) {
  btnPadBattle.addEventListener('click', (e) => {
    e.preventDefault();
    quickJumpBattle();
  });
}

// =========================================================================
// Mobile / Touch Outside-Screen Virtual Gamepad (8-Way Slide D-Pad + 6 Buttons)
// =========================================================================
function setTouchPadVisible(visible, save = false, notify = false) {
  document.body.classList.toggle('touch-pad-on', !!visible);
  if (btnTogglePad) {
    btnTogglePad.classList.toggle('active', !!visible);
    btnTogglePad.textContent = visible ? '🕹️ 隐藏手柄' : '🕹️ 虚拟手柄';
  }
  if (!visible) clearAllInputs();
  if (save) {
    try { localStorage.setItem('yuyu_hd_touchpad_v1', visible ? 'on' : 'off'); } catch {}
  }
  if (notify) {
    audio.playUiClick(visible ? 700 : 540);
    showToast(visible ? '🕹️ 已开启屏幕外虚拟手柄（支持多点触控搓招）' : '已隐藏虚拟手柄');
  }
}

(function initTouchGamepad() {
  let savedPref = null;
  try { savedPref = localStorage.getItem('yuyu_hd_touchpad_v1'); } catch {}
  const isMobileLike = (
    (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
    navigator.maxTouchPoints > 0 ||
    window.innerWidth <= 900
  );
  const initialVisible = savedPref ? (savedPref === 'on') : isMobileLike;
  setTouchPadVisible(initialVisible, false, false);

  if (btnTogglePad) {
    btnTogglePad.addEventListener('click', (e) => {
      e.currentTarget.blur();
      audio.init();
      const next = !document.body.classList.contains('touch-pad-on');
      setTouchPadVisible(next, true, true);
    });
  }

  // 1) 8-Way Smooth Sliding D-Pad (supports smooth ↓ -> ↘ -> → Spirit Gun motion!)
  if (dpadRingEl) {
    const dirEls = {
      UP:    dpadRingEl.querySelector('[data-dir="UP"]'),
      DOWN:  dpadRingEl.querySelector('[data-dir="DOWN"]'),
      LEFT:  dpadRingEl.querySelector('[data-dir="LEFT"]'),
      RIGHT: dpadRingEl.querySelector('[data-dir="RIGHT"]'),
    };
    const updateDpadFromPoint = (clientX, clientY) => {
      const rect = dpadRingEl.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const dx = clientX - cx;
      const dy = clientY - cy;
      const radius = rect.width * 0.5;
      const dist = Math.hypot(dx, dy);
      const deadzone = radius * 0.14;
      const maxPull = radius * 0.48;
      const pull = Math.min(dist, maxPull);
      const ang = Math.atan2(dy, dx);

      if (dpadPuckEl) {
        const px = dist > 1 ? Math.cos(ang) * pull : 0;
        const py = dist > 1 ? Math.sin(ang) * pull : 0;
        dpadPuckEl.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px)`;
        dpadPuckEl.classList.toggle('active', dist >= deadzone);
      }

      let mask = 0;
      if (dist >= deadzone) {
        // 8-way sector division (each diagonal gets a generous 45° cone so ↓↘→ is effortless!)
        const deg = (ang * 180 / Math.PI + 360) % 360;
        if (deg >= 337.5 || deg < 22.5)        mask = MD_BTN.RIGHT;
        else if (deg >= 22.5  && deg < 67.5)   mask = MD_BTN.DOWN | MD_BTN.RIGHT;
        else if (deg >= 67.5  && deg < 112.5)  mask = MD_BTN.DOWN;
        else if (deg >= 112.5 && deg < 157.5)  mask = MD_BTN.DOWN | MD_BTN.LEFT;
        else if (deg >= 157.5 && deg < 202.5)  mask = MD_BTN.LEFT;
        else if (deg >= 202.5 && deg < 247.5)  mask = MD_BTN.UP | MD_BTN.LEFT;
        else if (deg >= 247.5 && deg < 292.5)  mask = MD_BTN.UP;
        else                                   mask = MD_BTN.UP | MD_BTN.RIGHT;
      }

      if (mask !== touchDpadMask) {
        touchDpadMask = mask;
        if (mask) {
          latchedPadP1 |= mask;
          latchFramesLeft = Math.max(latchFramesLeft, 2);
        }
        recomputeTouchPad();
      }
      if (dirEls.UP)    dirEls.UP.classList.toggle('active', !!(mask & MD_BTN.UP));
      if (dirEls.DOWN)  dirEls.DOWN.classList.toggle('active', !!(mask & MD_BTN.DOWN));
      if (dirEls.LEFT)  dirEls.LEFT.classList.toggle('active', !!(mask & MD_BTN.LEFT));
      if (dirEls.RIGHT) dirEls.RIGHT.classList.toggle('active', !!(mask & MD_BTN.RIGHT));
    };

    dpadRingEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      audio.init();
      if (dpadPointerId !== null) return;
      dpadPointerId = e.pointerId;
      dpadRingEl.setPointerCapture?.(e.pointerId);
      updateDpadFromPoint(e.clientX, e.clientY);
      navigator.vibrate?.(8);
    });
    dpadRingEl.addEventListener('pointermove', (e) => {
      if (e.pointerId !== dpadPointerId) return;
      e.preventDefault();
      updateDpadFromPoint(e.clientX, e.clientY);
    });
    const endDpad = (e) => {
      if (e.pointerId !== dpadPointerId) return;
      e.preventDefault();
      resetDpadVisual();
    };
    dpadRingEl.addEventListener('pointerup', endDpad);
    dpadRingEl.addEventListener('pointercancel', endDpad);
    dpadRingEl.addEventListener('lostpointercapture', endDpad);
  }

  // 2) Multi-Touch Action Buttons (A/B/C/X/Y/Z + START + MODE)
  document.querySelectorAll('.pad-wing [data-btn]').forEach((btn) => {
    const keyName = btn.dataset.btn;
    const bit = MD_BTN[keyName];
    if (!bit) return;

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      audio.init();
      btn.setPointerCapture?.(e.pointerId);
      activeTouchBtns.set(e.pointerId, { el: btn, bit });
      btn.classList.add('pressed');
      latchedPadP1 |= bit;
      latchFramesLeft = Math.max(latchFramesLeft, 4);
      recomputeTouchPad();
      navigator.vibrate?.(10);
    });

    const releaseBtn = (e) => {
      if (!activeTouchBtns.has(e.pointerId)) return;
      e.preventDefault();
      activeTouchBtns.delete(e.pointerId);
      let stillHeld = false;
      for (const entry of activeTouchBtns.values()) {
        if (entry.el === btn) { stillHeld = true; break; }
      }
      if (!stillHeld) btn.classList.remove('pressed');
      recomputeTouchPad();
    };
    btn.addEventListener('pointerup', releaseBtn);
    btn.addEventListener('pointercancel', releaseBtn);
    btn.addEventListener('lostpointercapture', releaseBtn);
  });
})();

btnMoves.addEventListener('click',    (e) => { e.currentTarget.blur(); openModal(drawerMoves); });
btnSettings.addEventListener('click', (e) => { e.currentTarget.blur(); openModal(modalSettings); });
brandHome.addEventListener('click',   () => resetGame('🔄 已返回主标题'));

document.getElementById('btn-jump-arena').addEventListener('click', () => quickJumpBattle());
document.getElementById('btn-jump-select').addEventListener('click', () => {
  if (charSelectStateBytes) { loadState(charSelectStateBytes); closeAllModals(); audio.playUiClick(700); showToast('已直达：11人全高清选人界面'); }
});
document.getElementById('btn-jump-vs').addEventListener('click', () => {
  if (vsScreenStateBytes) { loadState(vsScreenStateBytes); closeAllModals(); audio.playUiClick(700); showToast('已直达：VS 对决过场'); }
});
document.getElementById('btn-reset').addEventListener('click', () => resetGame('🔄 游戏已复位重启'));

btnMute.addEventListener('click', (e) => {
  e.currentTarget.blur();
  audio.init();
  audio.setMuted(!audio.muted);
  btnMute.textContent = audio.muted ? '🔇' : '🔊';
  showToast(audio.muted ? '声音已静音' : '声音已开启');
});
btnFullscreen.addEventListener('click', (e) => {
  e.currentTarget.blur();
  audio.init();
  if (!document.fullscreenElement) viewportEl.requestFullscreen?.();
  else document.exitFullscreen?.();
});
viewportEl.addEventListener('click', () => audio.init());

// =========================================================================
// Main Boot & 60fps Commercial Render Pipeline
// =========================================================================
async function boot() {
  statusEl.textContent = '正在加载全高清复刻资源（11角色 · 8场景 · 高清音频与永久存档）...';
  applyVideoPrefsToUI();
  applyAudioPrefsToUI();

  const [gpgxMod, romBuf] = await Promise.all([
    window.createGpgxHD({ locateFile: (f) => `./wasm/${f}` }),
    fetch('./rom/yuyu.md').then((r) => r.arrayBuffer()),
    saveStore.init(),
    charsHD.loadAssets(),
    stageHD.loadAssets(),
    hudHD.loadAssets(),
    charSelectHD.loadAssets(),
    menuHD.loadAssets(),
  ]);
  mod = gpgxMod;

  await Promise.all([
    fetch('./assets/raw/battle_arena.state').then(async r => { if (r.ok) arenaBattleStateBytes = new Uint8Array(await r.arrayBuffer()); }).catch(() => {}),
    fetch('./assets/raw/battle_yusuke.state').then(async r => { if (r.ok) quickBattleStateBytes = new Uint8Array(await r.arrayBuffer()); }).catch(() => {}),
    fetch('./assets/raw/vs_screen.state').then(async r => { if (r.ok) vsScreenStateBytes = new Uint8Array(await r.arrayBuffer()); }).catch(() => {}),
    fetch('./assets/raw/vs_2v2.state').then(async r => { if (r.ok) vs2v2StateBytes = new Uint8Array(await r.arrayBuffer()); }).catch(() => {}),
    fetch('./assets/raw/charselect.state').then(async r => { if (r.ok) charSelectStateBytes = new Uint8Array(await r.arrayBuffer()); }).catch(() => {}),
    fetch('./assets/raw/stageselect.state').then(async r => { if (r.ok) stageSelectStateBytes = new Uint8Array(await r.arrayBuffer()); }).catch(() => {}),
  ]);
  if (arenaBattleStateBytes || quickBattleStateBytes) {
    btnQuickBattle.disabled = false;
  }

  const romBytes = new Uint8Array(romBuf);
  charsHD.buildBustTileLookup(romBytes);
  const romPtr = mod._malloc(romBytes.length);
  mod.HEAPU8.set(romBytes, romPtr);
  if (!mod._gpgx_load_rom(romPtr, romBytes.length)) {
    statusEl.textContent = 'ROM 加载失败！';
    return;
  }
  mod._free(romPtr);

  offscreen = document.createElement('canvas');
  offscreen.width = 320;
  offscreen.height = 224;
  offCtx = offscreen.getContext('2d');
  offImgData = offCtx.createImageData(320, 224);

  const urlParams = new URLSearchParams(location.search);
  const reqStyle = urlParams.get('style');
  const initialStyle = (reqStyle && STYLE_CYCLE.includes(reqStyle))
    ? reqStyle
    : (STYLE_CYCLE.includes(videoPrefs.style) ? videoPrefs.style : 'manga');
  setStyleMode(initialStyle, false);
  if (urlParams.get('mazoku') === '1') {
    await setMazokuMode(true, false);
  }

  if (urlParams.get('select') === '1' && charSelectStateBytes) {
    loadState(charSelectStateBytes);
  } else if (urlParams.get('stage') === '1' && stageSelectStateBytes) {
    loadState(stageSelectStateBytes);
  } else if (urlParams.get('vs2v2') === '1' && vs2v2StateBytes) {
    loadState(vs2v2StateBytes);
  } else if (urlParams.get('vs') === '1' && vsScreenStateBytes) {
    loadState(vsScreenStateBytes);
  } else if (urlParams.get('battle') === 'subspace' && quickBattleStateBytes) {
    loadState(quickBattleStateBytes);
  } else if (location.search.includes('battle=1') && (arenaBattleStateBytes || quickBattleStateBytes)) {
    loadState(arenaBattleStateBytes || quickBattleStateBytes);
  }

  statusEl.textContent = `引擎就绪 · ${STYLE_LABELS[styleMode]} · 点击画面开启高清母带音效`;
  showToast('按 H 切画风 · 按 M 看招式表 · F5/F8 永久存读档 · Esc 音频设置');
  const splashEl = document.getElementById('boot-splash'); if (splashEl) splashEl.classList.add('hidden');
  running = true;

  const FRAME_MS = 1000 / 60;
  let lastTime = performance.now();
  let acc = 0;
  let uiTimer = lastTime;

  function loop(now) {
    if (!running) return;
    requestAnimationFrame(loop);

    const dt = Math.min(now - lastTime, 50);
    lastTime = now;
    if (pausedByUI) return;
    applyScreenShakeFrame(now);
    acc += dt;

    let stepped = false;
    while (acc >= FRAME_MS) {
      acc -= FRAME_MS;
      const effectivePad = padStateP1 | touchPadP1 | (latchFramesLeft > 0 ? latchedPadP1 : 0) | pollGamepad();
      if (latchFramesLeft > 0) {
        latchFramesLeft--;
        if (latchFramesLeft === 0) latchedPadP1 = 0;
      }
      mod._gpgx_set_pad(0, effectivePad);
      mod._gpgx_run_frame();

      const samples = mod._gpgx_get_audio_samples();
      if (samples > 0) {
        const aptr = mod._gpgx_get_audio_ptr();
        audio.pushInt16Interleaved(mod.HEAP16.subarray(aptr >> 1, (aptr >> 1) + samples * 2), samples);
      }
      stepped = true;
    }

    if (stepped) {
      const vw = mod._gpgx_get_video_w() || 320;
      const vh = mod._gpgx_get_video_h() || 224;
      const pitch = mod._gpgx_get_video_pitch();
      const fbPtr = mod._gpgx_get_video_ptr();

      if (offscreen.width !== vw || offscreen.height !== vh) {
        offscreen.width = vw;
        offscreen.height = vh;
        offImgData = offCtx.createImageData(vw, vh);
      }
      const dst = offImgData.data;
      for (let row = 0; row < vh; row++) {
        dst.set(mod.HEAPU8.subarray(fbPtr + row * pitch, fbPtr + row * pitch + vw * 4), row * vw * 4);
      }

      const r18 = mod.HEAPU8[mod._gpgx_get_vdp_reg_ptr() + 18];
      const allFighters = charsHD.scanFighters(mod);
      const battleFighters = allFighters.filter(f => f.isBattleSlot);
      if (battleFighters.length > 0) activeP1Cid = battleFighters[0].cid;

      const inBattle = (r18 === 6) && (battleFighters.length >= 2);
      const isOpCinema = (r18 === 2) && (allFighters.length >= 1);
      const isStageSelect = (r18 === 6 || r18 === 2) && (allFighters.length === 0);
      const isCharSelect = (r18 === 0) && (allFighters.length >= 10) && (styleMode !== 'raw') && charsHD.enabled;
      const stageAllowed = inBattle || isOpCinema || isStageSelect;
      let menuRes = { active: false, mode: null, label: '' };

      if (isCharSelect && charSelectHD.loaded) {
        baseCanvas.style.zIndex = '2';
        hdCanvas.style.zIndex = '3';
        mod._gpgx_set_hd_bg_transparent(1);
        mod._gpgx_set_hd_hide_top_lines(0);
        charSelectHD.render(mod, charsHD, stageCtx, hdCtx, hudCtx, allFighters, vw, vh);
        fxUpscaler.renderText(dst, vw, vh, baseCtx);
      } else {
        charSelectHD.resetSession();
      }
      if (isCharSelect && charSelectHD.loaded) {
        // Already rendered above
      } else if (stageAllowed) {
        const stageActive = stageHD.render(mod, stageCtx, true, vw, vh, isOpCinema);
        mod._gpgx_set_hd_bg_transparent(stageActive ? 1 : 0);

        if (isStageSelect && stageActive && styleMode !== 'raw' && hudHD.enabled) {
          baseCanvas.style.zIndex = '2';
          hdCanvas.style.zIndex = '3';
          mod._gpgx_set_hd_hide_top_lines(0);
          baseCtx.clearRect(0, 0, baseCanvas.width, baseCanvas.height);
          hdCtx.clearRect(0, 0, hdCanvas.width, hdCanvas.height);
          menuHD.renderStageSelectOverlay(hudCtx, hudCanvas.width, hudCanvas.height, stageHD.currentStage?.cn || '');
        } else {
          const hudRes = hudHD.render(hudCtx, battleFighters, inBattle);
          const hudActive = hudRes.active;
          mod._gpgx_set_hd_hide_top_lines(hudActive ? 48 : 0);

          // Dispatch live combat audio & screen-shake polish events
          if (hudRes.events.ko) {
            audio.playKoImpact();
            triggerScreenShake(11, 280);
          } else if (hudRes.events.heavyHit > 0) {
            audio.playHeavyImpact(hudRes.events.heavyHit);
            triggerScreenShake(4.5 * hudRes.events.heavyHit, 120);
          }
          if (hudRes.events.spiritMax) {
            audio.playSpiritMax();
          }

          if (isOpCinema && stageActive && !hudActive) {
            const barH = Math.round(16 * (hudCanvas.height / vh));
            hudCtx.fillStyle = '#000';
            hudCtx.fillRect(0, 0, hudCanvas.width, barH);
            hudCtx.fillRect(0, hudCanvas.height - barH, hudCanvas.width, barH);
          }

          if (stageActive && styleMode !== 'raw') {
            // 实战中将特效层(#base-canvas)置于角色层(#hd-canvas)之上，避免灵丸蓄力球/枪口爆发/受击火花被角色贴图遮挡！
            baseCanvas.style.zIndex = '3';
            hdCanvas.style.zIndex = '2';
            const yusukeBases = allFighters.filter(f => f.cid === 3).map(f => f.vramBase);
            fxUpscaler.demonEnergyMode = !!(mazokuActive && yusukeBases.length > 0 && styleMode !== 'raw');
            fxUpscaler.render(dst, vw, vh, baseCtx, mod, yusukeBases);
          } else {
            baseCanvas.style.zIndex = '2';
            hdCanvas.style.zIndex = '3';
            offCtx.putImageData(offImgData, 0, 0);
            baseCtx.clearRect(0, 0, baseCanvas.width, baseCanvas.height);
            baseCtx.imageSmoothingEnabled = (styleMode !== 'raw');
            baseCtx.drawImage(offscreen, 0, 0, vw, vh, 0, 0, baseCanvas.width, baseCanvas.height);
          }
          charsHD.renderOverlay(mod, hdCtx, allFighters, hdCanvas.width / vw, hdCanvas.height / vh, stageActive);
        }
      } else {
        baseCanvas.style.zIndex = '2';
        hdCanvas.style.zIndex = '3';
        mod._gpgx_set_hd_hide_top_lines(0);
        charsHD.renderOverlay(mod, hdCtx, allFighters, hdCanvas.width / vw, hdCanvas.height / vh);

        menuRes = (hudHD.enabled && styleMode !== 'raw')
          ? menuHD.detectAndRender(mod, stageCtx, hudCtx, charsHD, vw, vh, styleMode, charsHD.lastStats.bustHits)
          : { active: false, mode: null, label: '', hideBaseCanvas: false, transparentBg: false };

        if (menuRes.active) {
          mod._gpgx_set_hd_bg_transparent(menuRes.transparentBg ? 1 : 0);
          if (menuRes.hideBaseCanvas) {
            baseCtx.clearRect(0, 0, baseCanvas.width, baseCanvas.height);
          } else if (menuRes.keyBlueBg) {
            fxUpscaler.renderSubmenuText(dst, vw, vh, baseCtx);
          } else {
            fxUpscaler.renderText(dst, vw, vh, baseCtx);
          }
        } else {
          stageCtx.clearRect(0, 0, stageCanvas.width, stageCanvas.height);
          hudCtx.clearRect(0, 0, hudCanvas.width, hudCanvas.height);
          mod._gpgx_set_hd_bg_transparent(0);
          if (styleMode !== 'raw') {
            fxUpscaler.renderText(dst, vw, vh, baseCtx);
          } else {
            offCtx.putImageData(offImgData, 0, 0);
            baseCtx.clearRect(0, 0, baseCanvas.width, baseCanvas.height);
            baseCtx.imageSmoothingEnabled = false;
            baseCtx.drawImage(offscreen, 0, 0, vw, vh, 0, 0, baseCanvas.width, baseCanvas.height);
          }
        }
      }

      if (now - uiTimer >= 700) {
        let loc = '菜单中';
        if (isCharSelect) loc = '选人界面（11人全高清）';
        else if (menuRes.active) loc = menuRes.label;
        else if (inBattle) {
          const stName = stageHD.currentStage ? stageHD.currentStage.cn : '战斗场景';
          const fStr = charsHD.lastStats.activeFighters
            .map(s => s.replace(/#\d+\([^)]*\)/g, '').trim())
            .join(' vs ');
          loc = `${fStr} · ${stName}`;
        } else if (isStageSelect && stageHD.currentStage) {
          loc = `场景选择 · ${stageHD.currentStage.cn}`;
        } else if (isOpCinema) {
          loc = `片头动画 · ${stageHD.currentStage ? stageHD.currentStage.cn : '演示'}`;
        }
        currentLocLabel = loc;
        const audioTag = audio.muted ? '静音' : (audio.mode === 'remaster' ? '影院母带' : (audio.mode === 'arcade' ? '街机低音' : 'MD原声'));
        statusEl.textContent = `60fps · ${STYLE_LABELS[styleMode]} · ${audioTag} · ${loc}`;
        uiTimer = now;
      }
    }
  }

  requestAnimationFrame(loop);
}

boot();
