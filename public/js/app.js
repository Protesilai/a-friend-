import * as api from './api.js';
import * as store from './storage.js';
import { Editor } from './editor.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  mode: 't2v',
  imageData: null, // base64 data url for i2v
  activeClipId: null,
  abort: null,
};

const editor = new Editor();

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------
function switchView(name) {
  $$('.view').forEach((v) => v.classList.remove('active'));
  $(`#view-${name}`).classList.add('active');
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  if (name === 'library') renderLibrary();
  if (name === 'settings') renderStorage();
}

$$('.nav-btn').forEach((btn) =>
  btn.addEventListener('click', () => switchView(btn.dataset.view)),
);

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------
let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}

// ---------------------------------------------------------------------------
// Generate view
// ---------------------------------------------------------------------------
$$('#modeSwitch .seg-btn').forEach((btn) =>
  btn.addEventListener('click', () => {
    state.mode = btn.dataset.mode;
    $$('#modeSwitch .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    $('#imageBox').classList.toggle('hidden', state.mode !== 'i2v');
  }),
);

$$('.chip').forEach((chip) =>
  chip.addEventListener('click', () => {
    const ta = $('#prompt');
    const add = chip.dataset.add;
    ta.value = ta.value ? `${ta.value.replace(/,\s*$/, '')}, ${add}` : add;
    ta.focus();
  }),
);

$('#imageDrop').addEventListener('click', () => $('#imageInput').click());
$('#imageInput').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    state.imageData = reader.result;
    const img = $('#imagePreview');
    img.src = reader.result;
    img.classList.remove('hidden');
    $('#dropHint').classList.add('hidden');
    $('#clearImage').classList.remove('hidden');
  };
  reader.readAsDataURL(file);
});
$('#clearImage').addEventListener('click', () => {
  state.imageData = null;
  $('#imagePreview').classList.add('hidden');
  $('#dropHint').classList.remove('hidden');
  $('#clearImage').classList.add('hidden');
  $('#imageInput').value = '';
});

$('#generateBtn').addEventListener('click', generate);

async function generate() {
  const prompt = $('#prompt').value.trim();
  if (state.mode === 'i2v' && !state.imageData) {
    return toast('Выберите фото для режима «Фото → Видео»');
  }
  if (!prompt && state.mode === 't2v') {
    return toast('Введите промпт');
  }

  const btn = $('#generateBtn');
  const statusEl = $('#genStatus');
  const errEl = $('#genError');
  btn.disabled = true;
  errEl.classList.add('hidden');
  statusEl.classList.remove('hidden');
  setStatus('Запуск задачи…', '');

  const payload = {
    model: $('#model').value,
    prompt,
    duration: $('#duration').value,
    resolution: $('#resolution').value,
    prompt_optimizer: $('#optimizer').checked,
  };
  if (state.mode === 'i2v' && state.imageData) {
    payload.first_frame_image = state.imageData;
  }

  const controller = new AbortController();
  state.abort = controller;

  try {
    const taskId = await api.createTask(payload);
    setStatus('Видео генерируется…', 'Это может занять 1–3 минуты. Не закрывайте вкладку.');

    const fileId = await api.waitForTask(
      taskId,
      (status) => setStatus('Видео генерируется…', statusLabel(status)),
      controller.signal,
    );

    setStatus('Загрузка видео…', '');
    const blob = await api.downloadVideo(fileId);

    const clip = {
      id: `clip_${taskId}`,
      blob,
      prompt: prompt || '(фото → видео)',
      model: payload.model,
      resolution: payload.resolution,
      duration: payload.duration,
      createdAt: Date.now(),
    };
    await store.saveClip(clip);

    statusEl.classList.add('hidden');
    btn.disabled = false;
    toast('Готово! Видео в библиотеке 🎉');
    switchView('library');
    openPlayer(clip.id);
  } catch (err) {
    statusEl.classList.add('hidden');
    btn.disabled = false;
    errEl.textContent = `⚠️ ${err.message}`;
    errEl.classList.remove('hidden');
  } finally {
    state.abort = null;
  }
}

function setStatus(title, sub) {
  $('#genStatusTitle').textContent = title;
  $('#genStatusSub').textContent = sub;
}

function statusLabel(status) {
  const map = {
    Queueing: 'В очереди…',
    Preparing: 'Подготовка…',
    Processing: 'Обработка…',
  };
  return map[status] || `Статус: ${status}`;
}

// ---------------------------------------------------------------------------
// Library view
// ---------------------------------------------------------------------------
async function renderLibrary() {
  const grid = $('#libraryGrid');
  const empty = $('#libEmpty');
  const clips = await store.getAllClips();
  grid.innerHTML = '';
  empty.classList.toggle('hidden', clips.length > 0);

  clips.forEach((clip) => {
    const card = document.createElement('div');
    card.className = 'lib-card';
    const url = URL.createObjectURL(clip.blob);
    card.innerHTML = `
      <video src="${url}#t=0.1" muted playsinline preload="metadata"></video>
      <span class="lib-badge">${clip.resolution || ''}</span>
      <div class="lib-meta"><div class="lib-prompt">${escapeHtml(clip.prompt || '')}</div></div>
    `;
    card.addEventListener('click', () => openPlayer(clip.id));
    grid.appendChild(card);
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// ---------------------------------------------------------------------------
// Player modal
// ---------------------------------------------------------------------------
async function openPlayer(id) {
  const clip = await store.getClip(id);
  if (!clip) return;
  state.activeClipId = id;
  const modal = $('#playerModal');
  const video = $('#modalVideo');
  video.src = URL.createObjectURL(clip.blob);
  $('#modalPrompt').textContent = clip.prompt || '';
  modal.classList.remove('hidden');
  video.play().catch(() => {});
}

function closePlayer() {
  const modal = $('#playerModal');
  const video = $('#modalVideo');
  video.pause();
  video.removeAttribute('src');
  video.load();
  modal.classList.add('hidden');
}

$('#closePlayer').addEventListener('click', closePlayer);
$('#playerModal').addEventListener('click', (e) => {
  if (e.target === $('#playerModal')) closePlayer();
});

$('#dlVideo').addEventListener('click', async () => {
  const clip = await store.getClip(state.activeClipId);
  if (clip) downloadBlob(clip.blob, `hailuo_${clip.id}.mp4`);
});

$('#delVideo').addEventListener('click', async () => {
  if (!state.activeClipId) return;
  if (!confirm('Удалить это видео?')) return;
  await store.deleteClip(state.activeClipId);
  closePlayer();
  renderLibrary();
  toast('Удалено');
});

$('#toEditor').addEventListener('click', async () => {
  const clip = await store.getClip(state.activeClipId);
  if (!clip) return;
  closePlayer();
  switchView('editor');
  await editor.addClip(clip);
  renderTimeline();
  toast('Клип добавлен в монтаж');
});

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ---------------------------------------------------------------------------
// Editor view
// ---------------------------------------------------------------------------
editor.init($('#editorCanvas'), {
  onChange: renderTimeline,
  onTime: (cur, total) => {
    $('#curTime').textContent = fmtTime(cur);
    $('#totalTime').textContent = fmtTime(total);
  },
});

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function renderTimeline() {
  const tl = $('#timeline');
  const emptyEl = $('#timelineEmpty');
  const hasClips = editor.clips.length > 0;
  emptyEl.classList.toggle('hidden', hasClips);
  $('#editorHint').classList.toggle('hidden', hasClips);
  $('#totalTime').textContent = fmtTime(editor.totalDuration());

  // Remove existing clip nodes (keep the empty label).
  tl.querySelectorAll('.tl-clip').forEach((n) => n.remove());

  editor.clips.forEach((clip, i) => {
    const el = document.createElement('div');
    el.className = 'tl-clip' + (i === editor.selected ? ' selected' : '');
    const v = document.createElement('video');
    v.src = clip.url + '#t=0.1';
    v.muted = true;
    v.playsInline = true;
    v.preload = 'metadata';
    el.appendChild(v);
    const idx = document.createElement('span');
    idx.className = 'tl-idx';
    idx.textContent = i + 1;
    el.appendChild(idx);
    el.addEventListener('click', () => {
      editor.select(i);
      renderInspector();
    });
    tl.appendChild(el);
  });

  renderInspector();
}

function renderInspector() {
  const insp = $('#clipInspector');
  const clip = editor.clips[editor.selected];
  if (!clip) {
    insp.classList.add('hidden');
    return;
  }
  insp.classList.remove('hidden');
  $('#inspectorTitle').textContent = `Клип ${editor.selected + 1} · ${clip.duration.toFixed(1)} с`;
  const ts = $('#trimStart');
  const te = $('#trimEnd');
  ts.max = clip.duration;
  te.max = clip.duration;
  ts.value = clip.trimStart;
  te.value = clip.trimEnd;
  $('#overlayText').value = clip.overlay || '';
  updateTrimLabel(clip);
}

function updateTrimLabel(clip) {
  $('#trimLabel').textContent = `${clip.trimStart.toFixed(1)} – ${clip.trimEnd.toFixed(1)} с`;
}

$('#trimStart').addEventListener('input', () => {
  const clip = editor.clips[editor.selected];
  if (!clip) return;
  let start = parseFloat($('#trimStart').value);
  let end = parseFloat($('#trimEnd').value);
  if (start > end - 0.2) start = end - 0.2;
  $('#trimStart').value = start;
  editor.setTrim(start, end);
  updateTrimLabel(clip);
});
$('#trimEnd').addEventListener('input', () => {
  const clip = editor.clips[editor.selected];
  if (!clip) return;
  let start = parseFloat($('#trimStart').value);
  let end = parseFloat($('#trimEnd').value);
  if (end < start + 0.2) end = start + 0.2;
  $('#trimEnd').value = end;
  editor.setTrim(start, end);
  updateTrimLabel(clip);
});
$('#overlayText').addEventListener('input', () => {
  editor.setOverlay($('#overlayText').value);
  const clip = editor.clips[editor.selected];
  if (clip) editor.drawFrame(clip);
});

$('#clipLeft').addEventListener('click', () => editor.move(-1));
$('#clipRight').addEventListener('click', () => editor.move(1));
$('#clipRemove').addEventListener('click', () => editor.removeSelected());

$('#addFromLibrary').addEventListener('click', () => {
  switchView('library');
  toast('Откройте видео и нажмите «В монтаж»');
});

const playBtn = $('#playBtn');
playBtn.addEventListener('click', async () => {
  if (editor.playing) {
    editor.stop();
    playBtn.textContent = '▶';
    return;
  }
  if (editor.clips.length === 0) return toast('Добавьте клипы');
  playBtn.textContent = '⏸';
  await editor.playSequence({ record: false });
  playBtn.textContent = '▶';
});

$('#exportBtn').addEventListener('click', async () => {
  if (editor.clips.length === 0) return toast('Нечего экспортировать');
  const statusEl = $('#exportStatus');
  statusEl.classList.remove('hidden');
  $('#exportSub').textContent = 'Рендеринг…';
  editor.onTime = (cur, total) => {
    const pct = total ? Math.round((cur / total) * 100) : 0;
    $('#exportSub').textContent = `${pct}%`;
    $('#curTime').textContent = fmtTime(cur);
  };
  try {
    const blob = await editor.playSequence({ record: true });
    if (blob) {
      const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
      downloadBlob(blob, `montage_${Date.now()}.${ext}`);
      toast('Экспорт готов ⤓');
    }
  } catch (err) {
    toast(`Ошибка экспорта: ${err.message}`);
  } finally {
    statusEl.classList.add('hidden');
    // restore time callback
    editor.onTime = (cur, total) => {
      $('#curTime').textContent = fmtTime(cur);
      $('#totalTime').textContent = fmtTime(total);
    };
  }
});

// ---------------------------------------------------------------------------
// Settings view
// ---------------------------------------------------------------------------
$('#apiKey').value = localStorage.getItem('minimax_api_key') || '';

$('#saveSettings').addEventListener('click', () => {
  const key = $('#apiKey').value.trim();
  if (key) localStorage.setItem('minimax_api_key', key);
  else localStorage.removeItem('minimax_api_key');
  const saved = $('#settingsSaved');
  saved.classList.remove('hidden');
  setTimeout(() => saved.classList.add('hidden'), 2000);
});

$('#clearLibrary').addEventListener('click', async () => {
  if (!confirm('Удалить ВСЕ видео из библиотеки?')) return;
  await store.clearAll();
  renderLibrary();
  renderStorage();
  toast('Библиотека очищена');
});

async function renderStorage() {
  const { usage, quota } = await store.estimateStorage();
  const clips = await store.getAllClips();
  const mb = (b) => (b / 1024 / 1024).toFixed(1);
  $('#storageInfo').textContent = quota
    ? `${clips.length} видео · занято ${mb(usage)} МБ из ~${mb(quota)} МБ`
    : `${clips.length} видео сохранено`;
}

async function initHealth() {
  const h = await api.health();
  if (h.serverKey) $('#serverKeyNote').classList.remove('hidden');
}
initHealth();

// ---------------------------------------------------------------------------
// PWA install prompt
// ---------------------------------------------------------------------------
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  $('#installBtn').classList.remove('hidden');
});
$('#installBtn').addEventListener('click', async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  $('#installBtn').classList.add('hidden');
});

// Service worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// Warn before leaving mid-generation.
window.addEventListener('beforeunload', (e) => {
  if (state.abort) {
    e.preventDefault();
    e.returnValue = '';
  }
});
