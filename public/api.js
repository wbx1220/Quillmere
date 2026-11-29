export async function api(path, method = 'GET', body, contentType = 'application/json') {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? {} : {'Content-Type':contentType},
    body: body === undefined ? undefined : contentType === 'application/json' ? JSON.stringify(body) : body,
    cache:'no-store',
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error?.message || data?.error || data?.message || `请求失败 (${response.status})`);
    error.status = response.status;
    error.snapshot = data?.snapshot;
    error.code = data?.code;
    error.me = data?.me;
    throw error;
  }
  if (!data) throw new Error('服务返回了空响应');
  return data;
}

export function zipProjectName(file) {
  return file?.name.replace(/\.zip$/i, '').slice(0, 120) || '';
}

export function importProjectZip(file, name) {
  name = name.trim();
  if (!file || !name) throw new Error('请选择 ZIP 文件并填写项目名称。');
  if (file.size > 64 * 1024 * 1024) throw new Error('项目 ZIP 超过 64 MiB。');
  return api('/api/projects/import?' + new URLSearchParams({name}), 'POST', file, 'application/zip');
}
