// 高清母带音频引擎（HD Mastering & Interactive SFX Engine）
// 支持三档音质即时切换：
//   - 'remaster' : 现代影院母带（柔化 FM 毛刺 + 增强低频打击感 + 突出必杀语音 + 立体声场展宽 + 轻度厅堂空气感）
//   - 'arcade'   : 街机厅重低音（厚重低音炮 + 宽广厅堂环绕）
//   - 'raw'      : 1994 世嘉 MD 原版直出（完全旁路 DSP）
// 并内置高清互动音效层：重击低音冲击、灵力蓄满共鸣、KO 终结震响、主机级 UI 提示音。

export const AUDIO_MODES = {
  remaster: '现代影院母带 (推荐)',
  arcade:   '街机厅重低音',
  raw:      '1994 原版直出',
};

export class AudioStreamer {
  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.ctx = null;
    this.node = null;

    // Master & chain nodes
    this.emuInput = null;
    this.dryGain = null;
    this.fxIn = null;
    this.lowShelf = null;
    this.warmMid = null;
    this.voicePresence = null;
    this.deHarsh = null;
    this.airLowpass = null;
    this.reverbConvolver = null;
    this.reverbWet = null;
    this.reverbDry = null;
    this.stereoDelayL = null;
    this.stereoDelayR = null;
    this.stereoWidthGain = null;
    this.compressor = null;
    this.masterGain = null;
    this.sfxBus = null;

    // Persisted user preferences
    const saved = this._loadPrefs();
    this.muted = false;
    this.volume = saved.volume;
    this.mode = saved.mode;
    this.hdSfxEnabled = saved.hdSfxEnabled;

    // Ring buffer for stereo float32 samples (max ~0.25s latency buffer)
    this.capacity = 16384;
    this.leftBuf = new Float32Array(this.capacity);
    this.rightBuf = new Float32Array(this.capacity);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.buffered = 0;

    // Anti-spam cooldown for combat impact SFX
    this._lastImpactMs = 0;
    this._lastSpiritMaxMs = 0;
    this._lastKoMs = 0;
  }

  _loadPrefs() {
    const def = { volume: 0.78, mode: 'remaster', hdSfxEnabled: true };
    try {
      const raw = localStorage.getItem('yuyu_hd_audio_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          volume: typeof parsed.volume === 'number' ? Math.max(0, Math.min(1, parsed.volume)) : def.volume,
          mode: AUDIO_MODES[parsed.mode] ? parsed.mode : def.mode,
          hdSfxEnabled: typeof parsed.hdSfxEnabled === 'boolean' ? parsed.hdSfxEnabled : def.hdSfxEnabled,
        };
      }
    } catch {}
    return def;
  }

  _savePrefs() {
    try {
      localStorage.setItem('yuyu_hd_audio_v1', JSON.stringify({
        volume: this.volume,
        mode: this.mode,
        hdSfxEnabled: this.hdSfxEnabled,
      }));
    } catch {}
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx({ sampleRate: this.sampleRate });

    // Master output & safety brickwall compressor
    this.compressor = this.ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -10;
    this.compressor.knee.value = 14;
    this.compressor.ratio.value = 3.5;
    this.compressor.attack.value = 0.004;
    this.compressor.release.value = 0.14;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : this.volume;
    this.compressor.connect(this.masterGain);
    this.masterGain.connect(this.ctx.destination);

    // Interactive HD SFX bus (cleanly blended into master compressor)
    this.sfxBus = this.ctx.createGain();
    this.sfxBus.gain.value = this.hdSfxEnabled ? 0.55 : 0;
    this.sfxBus.connect(this.compressor);

    // Emulator audio stream input
    this.emuInput = this.ctx.createGain();
    this.emuInput.gain.value = 1.0;

    // 1) Raw bypass path
    this.dryGain = this.ctx.createGain();
    this.emuInput.connect(this.dryGain);
    this.dryGain.connect(this.masterGain);

    // 2) HD Mastering DSP Chain
    this.fxIn = this.ctx.createGain();
    this.emuInput.connect(this.fxIn);

    this.lowShelf = this.ctx.createBiquadFilter();
    this.lowShelf.type = 'lowshelf';
    this.lowShelf.frequency.value = 105;

    this.warmMid = this.ctx.createBiquadFilter();
    this.warmMid.type = 'peaking';
    this.warmMid.frequency.value = 240;
    this.warmMid.Q.value = 0.9;

    this.voicePresence = this.ctx.createBiquadFilter();
    this.voicePresence.type = 'peaking';
    this.voicePresence.frequency.value = 1650;
    this.voicePresence.Q.value = 1.1;

    this.deHarsh = this.ctx.createBiquadFilter();
    this.deHarsh.type = 'peaking';
    this.deHarsh.frequency.value = 4800;
    this.deHarsh.Q.value = 1.6;

    this.airLowpass = this.ctx.createBiquadFilter();
    this.airLowpass.type = 'lowpass';
    this.airLowpass.frequency.value = 14800;
    this.airLowpass.Q.value = 0.65;

    this.fxIn.connect(this.lowShelf);
    this.lowShelf.connect(this.warmMid);
    this.warmMid.connect(this.voicePresence);
    this.voicePresence.connect(this.deHarsh);
    this.deHarsh.connect(this.airLowpass);

    // Subtle Stereo Widener + Clean Studio Hall Ambience
    this.reverbDry = this.ctx.createGain();
    this.reverbWet = this.ctx.createGain();
    this.reverbConvolver = this.ctx.createConvolver();
    this.reverbConvolver.buffer = this._createStudioHallIR(0.58, 2.8);

    // Micro Haas stereo shimmer (left +5ms, right +11ms, very subtle)
    const splitter = this.ctx.createChannelSplitter(2);
    const merger = this.ctx.createChannelMerger(2);
    this.stereoDelayL = this.ctx.createDelay(0.05);
    this.stereoDelayR = this.ctx.createDelay(0.05);
    this.stereoDelayL.delayTime.value = 0.0045;
    this.stereoDelayR.delayTime.value = 0.0095;
    this.stereoWidthGain = this.ctx.createGain();

    this.airLowpass.connect(this.reverbDry);
    this.reverbDry.connect(this.compressor);

    this.airLowpass.connect(this.reverbConvolver);
    this.reverbConvolver.connect(this.reverbWet);
    this.reverbWet.connect(this.compressor);

    this.airLowpass.connect(splitter);
    splitter.connect(this.stereoDelayL, 1); // cross-feed right into delayed left
    splitter.connect(this.stereoDelayR, 0); // cross-feed left into delayed right
    this.stereoDelayL.connect(merger, 0, 0);
    this.stereoDelayR.connect(merger, 0, 1);
    merger.connect(this.stereoWidthGain);
    this.stereoWidthGain.connect(this.compressor);

    // ScriptProcessorNode for zero-dependency WASM audio streaming
    this.node = this.ctx.createScriptProcessor(1024, 0, 2);
    this.node.onaudioprocess = (e) => {
      const outL = e.outputBuffer.getChannelData(0);
      const outR = e.outputBuffer.getChannelData(1);
      const n = outL.length;
      if (this.buffered < n) {
        outL.fill(0);
        outR.fill(0);
        return;
      }
      for (let i = 0; i < n; i++) {
        outL[i] = this.leftBuf[this.readIdx];
        outR[i] = this.rightBuf[this.readIdx];
        this.readIdx = (this.readIdx + 1) & (this.capacity - 1);
      }
      this.buffered -= n;
    };
    this.node.connect(this.emuInput);

    this._applyModeDSP();
  }

  _createStudioHallIR(durationSec, decay) {
    const len = Math.floor(this.ctx.sampleRate * durationSec);
    const buf = this.ctx.createBuffer(2, len, this.ctx.sampleRate);
    // Deterministic seeded PRNG for silky smooth studio impulse response
    let seed = 19940930;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        // Skip first 12ms pre-delay for crystal-clear transients
        if (i < this.ctx.sampleRate * 0.012) {
          data[i] = 0;
          continue;
        }
        const env = Math.pow(1 - t, decay) * (1 - Math.exp(-t * 45));
        // Gentle low-pass on reverb tail so high frequencies never hiss
        lp = lp * 0.62 + rand() * 0.38;
        data[i] = lp * env * 0.65;
      }
    }
    return buf;
  }

  _applyModeDSP() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.mode === 'raw') {
      this.dryGain.gain.setTargetAtTime(1.0, now, 0.02);
      this.fxIn.gain.setTargetAtTime(0.0, now, 0.02);
    } else if (this.mode === 'arcade') {
      this.dryGain.gain.setTargetAtTime(0.0, now, 0.02);
      this.fxIn.gain.setTargetAtTime(1.0, now, 0.02);
      this.lowShelf.gain.setTargetAtTime(7.2, now, 0.03);
      this.warmMid.gain.setTargetAtTime(2.6, now, 0.03);
      this.voicePresence.gain.setTargetAtTime(2.5, now, 0.03);
      this.deHarsh.gain.setTargetAtTime(-3.8, now, 0.03);
      this.airLowpass.frequency.setTargetAtTime(13800, now, 0.03);
      this.reverbDry.gain.setTargetAtTime(0.92, now, 0.03);
      this.reverbWet.gain.setTargetAtTime(0.24, now, 0.03);
      this.stereoWidthGain.gain.setTargetAtTime(0.20, now, 0.03);
    } else {
      // 'remaster' — Modern Studio Cinema Mastering
      this.dryGain.gain.setTargetAtTime(0.0, now, 0.02);
      this.fxIn.gain.setTargetAtTime(1.0, now, 0.02);
      this.lowShelf.gain.setTargetAtTime(4.8, now, 0.03);
      this.warmMid.gain.setTargetAtTime(1.8, now, 0.03);
      this.voicePresence.gain.setTargetAtTime(2.3, now, 0.03);
      this.deHarsh.gain.setTargetAtTime(-3.0, now, 0.03);
      this.airLowpass.frequency.setTargetAtTime(15200, now, 0.03);
      this.reverbDry.gain.setTargetAtTime(0.95, now, 0.03);
      this.reverbWet.gain.setTargetAtTime(0.14, now, 0.03);
      this.stereoWidthGain.gain.setTargetAtTime(0.14, now, 0.03);
    }
    if (this.sfxBus) {
      this.sfxBus.gain.setTargetAtTime(this.hdSfxEnabled && this.mode !== 'raw' ? 0.55 : 0, now, 0.02);
    }
  }

  setMode(mode) {
    if (!AUDIO_MODES[mode]) return;
    this.mode = mode;
    this._savePrefs();
    this._applyModeDSP();
  }

  setHdSfxEnabled(enabled) {
    this.hdSfxEnabled = !!enabled;
    this._savePrefs();
    this._applyModeDSP();
  }

  pushInt16Interleaved(int16View, frameCount) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (this.buffered + frameCount > 5120) {
      const drop = this.buffered - 2048;
      if (drop > 0) {
        this.readIdx = (this.readIdx + drop) & (this.capacity - 1);
        this.buffered -= drop;
      }
    }
    const inv = 1 / 32768;
    for (let i = 0; i < frameCount; i++) {
      this.leftBuf[this.writeIdx] = int16View[i * 2] * inv;
      this.rightBuf[this.writeIdx] = int16View[i * 2 + 1] * inv;
      this.writeIdx = (this.writeIdx + 1) & (this.capacity - 1);
    }
    this.buffered = Math.min(this.capacity, this.buffered + frameCount);
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.masterGain) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.015);
    }
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    this._savePrefs();
    if (this.masterGain && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    }
  }

  // Clear queued audio samples cleanly on pause / loadState / reset to eliminate clicks & stale tails
  flushBuffer() {
    this.readIdx = 0;
    this.writeIdx = 0;
    this.buffered = 0;
    this.leftBuf.fill(0);
    this.rightBuf.fill(0);
  }

  // =========================================================================
  // High-Definition Interactive Synth SFX (Non-intrusive, studio-grade polish)
  // =========================================================================
  playUiClick(pitch = 640) {
    if (!this.ctx || this.ctx.state !== 'running' || this.muted || !this.hdSfxEnabled || this.mode === 'raw') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pitch, now);
    osc.frequency.exponentialRampToValueAtTime(pitch * 1.45, now + 0.055);
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  playSaveChime(isLoad = false) {
    if (!this.ctx || this.ctx.state !== 'running' || this.muted || !this.hdSfxEnabled || this.mode === 'raw') return;
    const now = this.ctx.currentTime;
    const notes = isLoad ? [523.25, 659.25, 783.99] : [587.33, 880.0];
    notes.forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      const t0 = now + idx * 0.065;
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.20, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(t0);
      osc.stop(t0 + 0.24);
    });
  }

  playSpiritMax() {
    const tMs = performance.now();
    if (tMs - this._lastSpiritMaxMs < 2400) return;
    this._lastSpiritMaxMs = tMs;
    if (!this.ctx || this.ctx.state !== 'running' || this.muted || !this.hdSfxEnabled || this.mode === 'raw') return;
    const now = this.ctx.currentTime;
    [523.25, 783.99, 1046.5].forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      const t0 = now + i * 0.04;
      osc.frequency.setValueAtTime(freq, t0);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.02, t0 + 0.32);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.14, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.34);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(t0);
      osc.stop(t0 + 0.36);
    });
  }

  playHeavyImpact(strength = 1.0) {
    const tMs = performance.now();
    if (tMs - this._lastImpactMs < 180) return;
    this._lastImpactMs = tMs;
    if (!this.ctx || this.ctx.state !== 'running' || this.muted || !this.hdSfxEnabled || this.mode === 'raw') return;
    const now = this.ctx.currentTime;
    const s = Math.max(0.5, Math.min(1.5, strength));
    // Clean cinema sub-bass punch
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(125 * s, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.22);
    g.gain.setValueAtTime(0.42 * s, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    osc.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.28);
  }

  playKoImpact() {
    const tMs = performance.now();
    if (tMs - this._lastKoMs < 2500) return;
    this._lastKoMs = tMs;
    if (!this.ctx || this.ctx.state !== 'running' || this.muted || !this.hdSfxEnabled || this.mode === 'raw') return;
    const now = this.ctx.currentTime;
    // Deep dramatic KO shockwave boom
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.65);
    g.gain.setValueAtTime(0.62, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.72);
    osc.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.75);
  }
}
