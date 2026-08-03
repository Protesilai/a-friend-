// Hailuo Video Studio — backend proxy for the MiniMax video API.
//
// The browser cannot call the MiniMax API directly (CORS + the API key must
// not be shipped to the client). This tiny Express server forwards a handful
// of requests and streams the rendered video back so the PWA can store and
// edit it on the device.

import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = process.env.PORT || 3000;
// International endpoint by default. Users in mainland China can override with
// MINIMAX_BASE_URL=https://api.minimaxi.com
const BASE_URL = (process.env.MINIMAX_BASE_URL || 'https://api.minimax.io').replace(/\/$/, '');
const SERVER_KEY = process.env.MINIMAX_API_KEY || '';

const app = express();
app.use(express.json({ limit: '25mb' })); // image-to-video sends base64 frames

// Resolve which API key to use: a per-request key from the app's Settings
// screen wins, otherwise fall back to the server env var.
function resolveKey(req) {
  const headerKey = req.get('x-api-key');
  return (headerKey && headerKey.trim()) || SERVER_KEY;
}

function requireKey(req, res) {
  const key = resolveKey(req);
  if (!key) {
    res.status(401).json({
      error:
        'API-ключ не задан. Введите ключ MiniMax в настройках приложения ' +
        'или задайте переменную окружения MINIMAX_API_KEY на сервере.',
    });
    return null;
  }
  return key;
}

async function minimaxFetch(key, urlPath, options = {}) {
  const resp = await fetch(`${BASE_URL}${urlPath}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await resp.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: resp.status, data };
}

// --- Create a generation task ------------------------------------------------
app.post('/api/generate', async (req, res) => {
  const key = requireKey(req, res);
  if (!key) return;

  const {
    model = 'MiniMax-Hailuo-02',
    prompt = '',
    duration,
    resolution,
    first_frame_image,
    prompt_optimizer = true,
  } = req.body || {};

  if (!prompt && !first_frame_image) {
    return res
      .status(400)
      .json({ error: 'Нужен хотя бы текстовый промпт или изображение первого кадра.' });
  }

  const body = { model, prompt, prompt_optimizer };
  if (duration) body.duration = Number(duration);
  if (resolution) body.resolution = resolution;
  if (first_frame_image) body.first_frame_image = first_frame_image;

  try {
    const { status, data } = await minimaxFetch(key, '/v1/video_generation', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    const code = data?.base_resp?.status_code;
    if (code && code !== 0) {
      return res.status(400).json({
        error: `MiniMax: ${data.base_resp.status_msg || 'ошибка'} (код ${code})`,
        base_resp: data.base_resp,
      });
    }
    res.status(status).json(data);
  } catch (err) {
    res.status(502).json({ error: `Не удалось связаться с MiniMax: ${err.message}` });
  }
});

// --- Poll task status --------------------------------------------------------
app.get('/api/status', async (req, res) => {
  const key = requireKey(req, res);
  if (!key) return;
  const taskId = req.query.task_id;
  if (!taskId) return res.status(400).json({ error: 'task_id обязателен' });

  try {
    const { status, data } = await minimaxFetch(
      key,
      `/v1/query/video_generation?task_id=${encodeURIComponent(taskId)}`,
    );
    res.status(status).json(data);
  } catch (err) {
    res.status(502).json({ error: `Ошибка запроса статуса: ${err.message}` });
  }
});

// --- Resolve a file_id into a download url -----------------------------------
app.get('/api/file', async (req, res) => {
  const key = requireKey(req, res);
  if (!key) return;
  const fileId = req.query.file_id;
  if (!fileId) return res.status(400).json({ error: 'file_id обязателен' });

  try {
    const { status, data } = await minimaxFetch(
      key,
      `/v1/files/retrieve?file_id=${encodeURIComponent(fileId)}`,
    );
    res.status(status).json(data);
  } catch (err) {
    res.status(502).json({ error: `Ошибка получения файла: ${err.message}` });
  }
});

// --- Stream the actual video bytes through the proxy -------------------------
// Downloading the MiniMax CDN url from the browser can be blocked by CORS, so
// we pull it server-side and pipe it to the client. The client then keeps the
// blob in IndexedDB for offline playback and editing.
app.get('/api/download', async (req, res) => {
  const key = requireKey(req, res);
  if (!key) return;
  const fileId = req.query.file_id;
  if (!fileId) return res.status(400).json({ error: 'file_id обязателен' });

  try {
    const { data } = await minimaxFetch(
      key,
      `/v1/files/retrieve?file_id=${encodeURIComponent(fileId)}`,
    );
    const url = data?.file?.download_url;
    if (!url) return res.status(404).json({ error: 'download_url не найден', data });

    const upstream = await fetch(url);
    if (!upstream.ok) {
      return res.status(502).json({ error: `CDN вернул ${upstream.status}` });
    }
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'video/mp4');
    const len = upstream.headers.get('content-length');
    if (len) res.setHeader('Content-Length', len);
    res.setHeader('Cache-Control', 'no-store');

    // Pipe the readable web stream to the express response.
    const reader = upstream.body.getReader();
    const pump = async () => {
      const { done, value } = await reader.read();
      if (done) return res.end();
      res.write(Buffer.from(value));
      return pump();
    };
    await pump();
  } catch (err) {
    res.status(502).json({ error: `Ошибка загрузки видео: ${err.message}` });
  }
});

// Report whether a server-side key is configured (so the UI can hint the user).
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, serverKey: Boolean(SERVER_KEY), baseUrl: BASE_URL });
});

// Static PWA assets.
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// SPA fallback.
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Hailuo Video Studio → http://localhost:${PORT}`);
  console.log(`MiniMax base URL: ${BASE_URL}`);
  console.log(`Server API key: ${SERVER_KEY ? 'задан' : 'не задан (вводится в приложении)'}`);
});
