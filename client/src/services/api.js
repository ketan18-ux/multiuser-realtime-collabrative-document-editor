const API_BASE = import.meta.env.VITE_API_URL || '';

export class ApiError extends Error {
  constructor(message, { status = 500, code = 'INTERNAL_ERROR', fields = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

/**
 * Centralized HTTP request helper. Always sends HTTP-only session cookies
 * (`credentials: 'include'`) and normalises API errors into ApiError.
 */
export async function apiRequest(path, { method = 'GET', body, signal, headers = {} } = {}) {
  const url = `${API_BASE}${path}`;
  const init = {
    method,
    credentials: 'include',
    signal,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };

  let response;
  try {
    response = await fetch(url, init);
  } catch (networkError) {
    if (networkError?.name === 'AbortError') throw networkError;
    throw new ApiError('Unable to reach the server. Check your connection and try again.', {
      status: 0,
      code: 'NETWORK_ERROR',
    });
  }

  if (response.status === 204) {
    return null;
  }

  let data = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await response.json().catch(() => null);
  }

  if (!response.ok) {
    const err = data?.error || {};
    throw new ApiError(err.message || `Request failed with status ${response.status}.`, {
      status: response.status,
      code: err.code || 'API_ERROR',
      fields: err.fields || null,
    });
  }

  return data;
}
