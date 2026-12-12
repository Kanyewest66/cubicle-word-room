const SESSION_PREFIX = 'cubicle_room_session_';

export function saveRoomSession(code, seat, token) {
  try {
    const key = SESSION_PREFIX + String(code).toUpperCase();
    localStorage.setItem(key, JSON.stringify({ code: String(code).toUpperCase(), seat, token }));
    sessionStorage.setItem('cubicle_active_room', String(code).toUpperCase());
  } catch {
    // ignore storage quota errors
  }
}

export function loadRoomSession(code) {
  try {
    const key = SESSION_PREFIX + String(code).toUpperCase();
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function getLastActiveRoomCode() {
  try {
    return sessionStorage.getItem('cubicle_active_room') || '';
  } catch {
    return '';
  }
}

export function clearActiveRoomCode() {
  try {
    sessionStorage.removeItem('cubicle_active_room');
  } catch {
    // ignore
  }
}

async function apiRequest(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error(data?.error || '网络开小差了，请稍后重试');
    err.code = data?.code || 'HTTP_ERROR';
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function createOnlineRoom(nickname) {
  const data = await apiRequest('/api/rooms', {
    method: 'POST',
    body: JSON.stringify({ nickname }),
  });
  saveRoomSession(data.code, data.seat, data.token);
  return data;
}

export async function peekOnlineRoom(code) {
  return apiRequest(`/api/rooms/${encodeURIComponent(String(code).toUpperCase())}`);
}

export async function joinOnlineRoom(code, nickname) {
  const data = await apiRequest(
    `/api/rooms/${encodeURIComponent(String(code).toUpperCase())}/join`,
    {
      method: 'POST',
      body: JSON.stringify({ nickname }),
    }
  );
  saveRoomSession(data.code, data.seat, data.token);
  return data;
}

export class OnlineRoomConnection {
  constructor(code, token, onState, onStatus) {
    this.code = String(code).toUpperCase();
    this.token = token;
    this.onState = onState;
    this.onStatus = onStatus;
    this.es = null;
    this.pollTimer = null;
    this.sseHealthy = false;
    this.closed = false;
    this.lastVersion = 0;
  }

  start() {
    this.closed = false;
    this.connectSSE();
    // Always run a gentle safety poll (fast if SSE drops, slow heartbeat if SSE is healthy)
    this.schedulePoll();
  }

  connectSSE() {
    if (this.closed || typeof EventSource === 'undefined') {
      this.sseHealthy = false;
      this.onStatus?.('polling');
      return;
    }

    if (this.es) {
      this.es.close();
      this.es = null;
    }

    const url = `/api/rooms/${encodeURIComponent(this.code)}/events?token=${encodeURIComponent(
      this.token
    )}`;
    const es = new EventSource(url);
    this.es = es;

    es.addEventListener('open', () => {
      if (this.closed) return;
      this.sseHealthy = true;
      this.onStatus?.('live');
    });

    es.addEventListener('state', (evt) => {
      if (this.closed) return;
      this.sseHealthy = true;
      this.onStatus?.('live');
      try {
        const nextState = JSON.parse(evt.data);
        this.emitState(nextState);
      } catch {
        // ignore malformed event
      }
    });

    es.addEventListener('ping', () => {
      if (this.closed) return;
      this.sseHealthy = true;
    });

    es.onerror = () => {
      if (this.closed) return;
      this.sseHealthy = false;
      this.onStatus?.('polling');
    };
  }

  schedulePoll() {
    if (this.closed) return;
    clearTimeout(this.pollTimer);
    const delay = this.sseHealthy ? 6000 : 1400;
    this.pollTimer = setTimeout(async () => {
      if (this.closed) return;
      try {
        const state = await this.fetchState();
        this.emitState(state);
      } catch (err) {
        if (err.status === 404 || err.status === 401) {
          this.onStatus?.('lost', err.message);
          this.stop();
          return;
        }
      }
      this.schedulePoll();
    }, delay);
  }

  emitState(state) {
    if (!state || typeof state.version !== 'number') return;
    if (state.version >= this.lastVersion) {
      this.lastVersion = state.version;
      this.onState?.(state);
    }
  }

  async fetchState() {
    return apiRequest(`/api/rooms/${encodeURIComponent(this.code)}/state`, {
      headers: { 'x-player-token': this.token },
    });
  }

  async submitWord(word) {
    const res = await apiRequest(`/api/rooms/${encodeURIComponent(this.code)}/word`, {
      method: 'POST',
      headers: { 'x-player-token': this.token },
      body: JSON.stringify({ word }),
    });
    if (res.state) this.emitState(res.state);
    return res;
  }

  async saveReason(roundIndex, reason) {
    const res = await apiRequest(`/api/rooms/${encodeURIComponent(this.code)}/reason`, {
      method: 'POST',
      headers: { 'x-player-token': this.token },
      body: JSON.stringify({ roundIndex, reason }),
    });
    if (res.state) this.emitState(res.state);
    return res;
  }

  async readyNext(reason) {
    const res = await apiRequest(`/api/rooms/${encodeURIComponent(this.code)}/next`, {
      method: 'POST',
      headers: { 'x-player-token': this.token },
      body: JSON.stringify({ reason }),
    });
    if (res.state) this.emitState(res.state);
    return res;
  }

  async playAgain() {
    const res = await apiRequest(`/api/rooms/${encodeURIComponent(this.code)}/again`, {
      method: 'POST',
      headers: { 'x-player-token': this.token },
    });
    if (res.state) this.emitState(res.state);
    return res;
  }

  stop() {
    this.closed = true;
    clearTimeout(this.pollTimer);
    if (this.es) {
      this.es.close();
      this.es = null;
    }
  }
}
