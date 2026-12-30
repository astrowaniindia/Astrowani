// The one place that talks to the server.
// Every call returns the parsed JSON; a failure throws ApiError with the
// server's own message, which is always written for a person to read.

export const API_BASE = 'https://backend.astrowani.com';
export const TERMS_URL = 'https://astrowani.com/term_conditions/';
export const PRIVACY_URL = 'https://astrowani.com/privacy-policy/';

export class ApiError extends Error {
  constructor(message, { status = 0, code = null, field = null } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

let tokenGetter = () => null;
let onUnauthorized = () => {};
export function configureApi({ getToken, unauthorized }) {
  tokenGetter = getToken;
  onUnauthorized = unauthorized;
}

async function request(method, path, body, { auth = true, timeoutMs = 15000 } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = auth ? tokenGetter() : null;
  if (token) headers.Authorization = `Bearer ${token}`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(API_BASE + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal,
    });
  } catch (e) {
    throw new ApiError('No connection. Please check your internet and try again.');
  } finally {
    clearTimeout(timer);
  }
  let json = null;
  try { json = await res.json(); } catch (_) { /* empty or not JSON */ }
  if (res.status === 401 && token) onUnauthorized();
  if (!res.ok || (json && json.success === false)) {
    throw new ApiError((json && json.message) || 'Something went wrong. Please try again.', {
      status: res.status, code: json && json.code, field: json && json.field,
    });
  }
  return json || {};
}

export const api = {
  get: (p, o) => request('GET', p, undefined, o),
  post: (p, b, o) => request('POST', p, b || {}, o),
  put: (p, b, o) => request('PUT', p, b || {}, o),
  patch: (p, b, o) => request('PATCH', p, b || {}, o),
  del: (p, o) => request('DELETE', p, undefined, o),
};
