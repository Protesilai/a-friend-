// Thin client for the backend proxy. All MiniMax calls go through /api/*.

function headers(json = true) {
  const h = {};
  const key = localStorage.getItem('minimax_api_key');
  if (key) h['x-api-key'] = key;
  if (json) h['Content-Type'] = 'application/json';
  return h;
}

async function asJson(resp) {
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || data?.base_resp?.status_msg || `Ошибка ${resp.status}`);
  }
  return data;
}

export async function health() {
  try {
    const resp = await fetch('/api/health');
    return await resp.json();
  } catch {
    return { ok: false, serverKey: false };
  }
}

// Create a generation task → returns task_id.
export async function createTask(payload) {
  const resp = await fetch('/api/generate', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(payload),
  });
  const data = await asJson(resp);
  if (!data.task_id) throw new Error('MiniMax не вернул task_id');
  return data.task_id;
}

// Poll a task → { status, file_id }.
export async function getStatus(taskId) {
  const resp = await fetch(`/api/status?task_id=${encodeURIComponent(taskId)}`, {
    headers: headers(false),
  });
  return asJson(resp);
}

// Download the finished video as a Blob (streamed through the proxy).
export async function downloadVideo(fileId) {
  const resp = await fetch(`/api/download?file_id=${encodeURIComponent(fileId)}`, {
    headers: headers(false),
  });
  if (!resp.ok) {
    const data = await resp.json().catch(() => ({}));
    throw new Error(data.error || `Ошибка загрузки ${resp.status}`);
  }
  return resp.blob();
}

// Poll until the task finishes. onProgress(statusString) is called each tick.
export async function waitForTask(taskId, onProgress, signal) {
  const terminalFail = new Set(['Fail', 'Failed', 'Unknown']);
  let attempts = 0;
  const maxAttempts = 150; // ~5 min at 2s interval

  while (attempts < maxAttempts) {
    if (signal?.aborted) throw new Error('Отменено');
    const data = await getStatus(taskId);
    const status = data.status || 'Processing';
    onProgress?.(status);

    if (status === 'Success') {
      if (!data.file_id) throw new Error('Задача завершена, но file_id отсутствует');
      return data.file_id;
    }
    if (terminalFail.has(status)) {
      throw new Error(`Генерация не удалась (статус: ${status})`);
    }
    attempts += 1;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error('Превышено время ожидания генерации');
}
