// Client-side video editor. Clips are played sequentially onto a <canvas>,
// honouring per-clip trim points and text overlays. Export re-plays the whole
// sequence while a MediaRecorder captures the canvas stream into one webm file.
//
// This keeps everything on-device (no server-side ffmpeg) and works on mobile
// browsers. Note: exported video is silent — MiniMax clips are typically
// music/ambience-free and MediaRecorder can't swap audio tracks mid-record.

const EXPORT_W = 1280;
const EXPORT_H = 720;

export class Editor {
  constructor() {
    this.clips = []; // { id, blob, url, video, duration, trimStart, trimEnd, overlay }
    this.selected = -1;
    this.canvas = null;
    this.ctx = null;
    this.playing = false;
    this.rafId = null;
    this.onChange = () => {};
    this.onTime = () => {};
  }

  init(canvas, { onChange, onTime } = {}) {
    this.canvas = canvas;
    this.canvas.width = EXPORT_W;
    this.canvas.height = EXPORT_H;
    this.ctx = canvas.getContext('2d');
    this.onChange = onChange || (() => {});
    this.onTime = onTime || (() => {});
    this.clear();
  }

  clear() {
    this.ctx.fillStyle = '#000';
    this.ctx.fillRect(0, 0, EXPORT_W, EXPORT_H);
  }

  async addClip(clip) {
    // clip: { id, blob, prompt }
    const url = URL.createObjectURL(clip.blob);
    const video = document.createElement('video');
    video.src = url;
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';

    const duration = await new Promise((resolve) => {
      video.onloadedmetadata = () => resolve(video.duration || 0);
      video.onerror = () => resolve(0);
    });

    const record = {
      id: clip.id,
      blob: clip.blob,
      url,
      video,
      duration,
      trimStart: 0,
      trimEnd: duration,
      overlay: '',
    };
    this.clips.push(record);
    this.selected = this.clips.length - 1;
    // Show a still frame of the newly added clip.
    video.currentTime = 0.05;
    video.onseeked = () => this.drawFrame(record);
    this.onChange();
  }

  removeSelected() {
    if (this.selected < 0) return;
    const [removed] = this.clips.splice(this.selected, 1);
    if (removed) URL.revokeObjectURL(removed.url);
    this.selected = Math.min(this.selected, this.clips.length - 1);
    if (this.clips.length === 0) this.clear();
    this.onChange();
  }

  move(dir) {
    const i = this.selected;
    const j = i + dir;
    if (i < 0 || j < 0 || j >= this.clips.length) return;
    [this.clips[i], this.clips[j]] = [this.clips[j], this.clips[i]];
    this.selected = j;
    this.onChange();
  }

  select(i) {
    this.selected = i;
    const clip = this.clips[i];
    if (clip) {
      clip.video.currentTime = clip.trimStart + 0.02;
      clip.video.onseeked = () => this.drawFrame(clip);
    }
    this.onChange();
  }

  setTrim(start, end) {
    const clip = this.clips[this.selected];
    if (!clip) return;
    clip.trimStart = Math.max(0, Math.min(start, clip.duration));
    clip.trimEnd = Math.max(clip.trimStart + 0.2, Math.min(end, clip.duration));
    clip.video.currentTime = clip.trimStart + 0.02;
    clip.video.onseeked = () => this.drawFrame(clip);
    this.onChange();
  }

  setOverlay(text) {
    const clip = this.clips[this.selected];
    if (clip) clip.overlay = text;
  }

  totalDuration() {
    return this.clips.reduce((s, c) => s + Math.max(0, c.trimEnd - c.trimStart), 0);
  }

  drawFrame(clip) {
    const { ctx } = this;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, EXPORT_W, EXPORT_H);
    const vw = clip.video.videoWidth || 16;
    const vh = clip.video.videoHeight || 9;
    const scale = Math.min(EXPORT_W / vw, EXPORT_H / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const dx = (EXPORT_W - dw) / 2;
    const dy = (EXPORT_H - dh) / 2;
    try {
      ctx.drawImage(clip.video, dx, dy, dw, dh);
    } catch {
      /* frame not ready yet */
    }
    if (clip.overlay) this.drawOverlay(clip.overlay);
  }

  drawOverlay(text) {
    const { ctx } = this;
    const fontSize = 48;
    ctx.font = `700 ${fontSize}px -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const metrics = ctx.measureText(text);
    const padX = 28;
    const boxW = Math.min(metrics.width + padX * 2, EXPORT_W - 40);
    const boxH = fontSize + 28;
    const x = EXPORT_W / 2;
    const y = EXPORT_H - 80;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    roundRect(ctx, x - boxW / 2, y - boxH / 2, boxW, boxH, 14);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText(text, x, y);
  }

  // Play (or record) the whole sequence. Returns a promise that resolves when
  // playback finishes or is stopped.
  async playSequence({ record = false } = {}) {
    if (this.clips.length === 0) return null;
    this.playing = true;

    let recorder = null;
    let chunks = [];
    let resolveBlob = null;
    let blobPromise = null;

    if (record) {
      const stream = this.canvas.captureStream(30);
      const mime = pickMime();
      recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunks = [];
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      blobPromise = new Promise((res) => (resolveBlob = res));
      recorder.onstop = () => resolveBlob(new Blob(chunks, { type: recorder.mimeType }));
      recorder.start(100);
    }

    const total = this.totalDuration();
    let elapsedBefore = 0;

    for (const clip of this.clips) {
      if (!this.playing) break;
      await this.playClip(clip, elapsedBefore, total);
      elapsedBefore += Math.max(0, clip.trimEnd - clip.trimStart);
    }

    this.playing = false;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    return record ? blobPromise : null;
  }

  playClip(clip, elapsedBefore, total) {
    return new Promise((resolve) => {
      const video = clip.video;
      video.currentTime = clip.trimStart;
      const start = () => {
        video
          .play()
          .then(() => tick())
          .catch(() => resolve());
      };
      const tick = () => {
        if (!this.playing) {
          video.pause();
          return resolve();
        }
        this.drawFrame(clip);
        const localElapsed = Math.max(0, video.currentTime - clip.trimStart);
        const cur = elapsedBefore + localElapsed;
        this.onTime(cur, total);
        if (video.currentTime >= clip.trimEnd || video.ended) {
          video.pause();
          return resolve();
        }
        this.rafId = requestAnimationFrame(tick);
      };
      // Seek first, then start.
      if (Math.abs(video.currentTime - clip.trimStart) > 0.05) {
        video.onseeked = () => {
          video.onseeked = null;
          start();
        };
      } else {
        start();
      }
    });
  }

  stop() {
    this.playing = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.clips.forEach((c) => c.video.pause());
  }

  reset() {
    this.stop();
    this.clips.forEach((c) => URL.revokeObjectURL(c.url));
    this.clips = [];
    this.selected = -1;
    if (this.ctx) this.clear();
    this.onChange();
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function pickMime() {
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4',
  ];
  for (const c of candidates) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(c)) return c;
  }
  return '';
}
