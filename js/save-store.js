// 持久化硬盘存档管理器（基于 IndexedDB）
// 支持保存 5 个带高清画面缩略图、对阵描述、保存时间戳的即时存档槽，
// 刷新网页或重启独立桌面客户端后存档永久保留；若环境禁用 IndexedDB 自动回退内存模式。

const DB_NAME = 'yuyu_hd_remaster_db';
const DB_VERSION = 1;
const STORE_NAME = 'save_slots';

export class SaveSlotStore {
  constructor(slotCount = 5) {
    this.slotCount = slotCount;
    this.db = null;
    this.slots = Array.from({ length: slotCount }, () => null);
  }

  async init() {
    if (!('indexedDB' in window)) return this.slots;
    try {
      this.db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'slot' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await this.loadAll();
    } catch (err) {
      console.warn('[SaveSlotStore] IndexedDB unavailable, falling back to memory:', err);
      this.db = null;
    }
    return this.slots;
  }

  async loadAll() {
    if (!this.db) return this.slots;
    try {
      const items = await new Promise((resolve, reject) => {
        const tx = this.db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
      for (const item of items) {
        if (item && typeof item.slot === 'number' && item.slot >= 0 && item.slot < this.slotCount) {
          // Ensure bytes is Uint8Array
          const bytes = item.bytes instanceof Uint8Array
            ? item.bytes
            : (item.bytes ? new Uint8Array(item.bytes) : null);
          this.slots[item.slot] = bytes ? { ...item, bytes } : null;
        }
      }
    } catch (err) {
      console.warn('[SaveSlotStore] loadAll error:', err);
    }
    return this.slots;
  }

  async put(slotIdx, bytes, meta = {}) {
    if (slotIdx < 0 || slotIdx >= this.slotCount) return null;
    const record = {
      slot: slotIdx,
      bytes: new Uint8Array(bytes),
      time: meta.time || new Date().toLocaleString('zh-CN', {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
      }),
      title: meta.title || '游戏中',
      thumb: meta.thumb || '',
    };
    this.slots[slotIdx] = record;
    if (this.db) {
      try {
        await new Promise((resolve, reject) => {
          const tx = this.db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } catch (err) {
        console.warn('[SaveSlotStore] put error:', err);
      }
    }
    return record;
  }

  async remove(slotIdx) {
    if (slotIdx < 0 || slotIdx >= this.slotCount) return;
    this.slots[slotIdx] = null;
    if (this.db) {
      try {
        await new Promise((resolve, reject) => {
          const tx = this.db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).delete(slotIdx);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } catch (err) {
        console.warn('[SaveSlotStore] delete error:', err);
      }
    }
  }

  get(slotIdx) {
    return this.slots[slotIdx] || null;
  }
}

// Capture a crisp 240x168 composite thumbnail from the 4 stacked HD game canvases
export function captureCompositeThumbnail(canvases, w = 240, h = 168) {
  try {
    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    const ctx = tmp.getContext('2d');
    ctx.fillStyle = '#050811';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    for (const c of canvases) {
      if (c && c.width > 0 && c.height > 0) {
        ctx.drawImage(c, 0, 0, w, h);
      }
    }
    return tmp.toDataURL('image/jpeg', 0.82);
  } catch {
    return '';
  }
}
