import {
  GameError,
  createRoomState,
  generateRoomCode,
  getSeatByToken,
  joinRoomState,
  markReadyNext,
  projectRoomForSeat,
  requestPlayAgain,
  saveReason,
  submitWord,
} from './engine.js';

const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours of inactivity

export class RoomStore {
  constructor() {
    this.rooms = new Map(); // code -> room
    this.subscribers = new Map(); // code -> Set<{ seat, send, close }>
    this.cleanupTimer = setInterval(() => this.cleanup(), 15 * 60 * 1000);
    if (this.cleanupTimer.unref) this.cleanupTimer.unref();
  }

  createRoom(nickname) {
    let code = '';
    for (let i = 0; i < 20; i += 1) {
      const candidate = generateRoomCode(4);
      if (!this.rooms.has(candidate)) {
        code = candidate;
        break;
      }
    }
    if (!code) {
      throw new GameError('当前房间已满，请稍后再试', 'CAPACITY_EXCEEDED', 503);
    }

    const room = createRoomState(code, nickname);
    this.rooms.set(code, room);
    this.subscribers.set(code, new Set());
    return {
      code,
      seat: 0,
      token: room.players[0].token,
      state: projectRoomForSeat(room, 0),
    };
  }

  getRoomOrThrow(code) {
    const normalized = String(code || '').trim().toUpperCase();
    const room = this.rooms.get(normalized);
    if (!room) {
      throw new GameError('找不到这个房间，请检查 4 位房间码', 'ROOM_NOT_FOUND', 404);
    }
    return room;
  }

  peekRoom(code) {
    const room = this.getRoomOrThrow(code);
    return {
      code: room.code,
      phase: room.phase,
      hostNickname: room.players[0]?.nickname || '',
      isFull: Boolean(room.players[1]),
    };
  }

  joinRoom(code, nickname) {
    const room = this.getRoomOrThrow(code);
    const { seat, token } = joinRoomState(room, nickname);
    this.broadcast(room.code);
    return {
      code: room.code,
      seat,
      token,
      state: projectRoomForSeat(room, seat),
    };
  }

  getState(code, token) {
    const room = this.getRoomOrThrow(code);
    const seat = this.authenticate(room, token);
    room.players[seat].lastSeenAt = Date.now();
    return projectRoomForSeat(room, seat);
  }

  submitWord(code, token, word) {
    const room = this.getRoomOrThrow(code);
    const seat = this.authenticate(room, token);
    room.players[seat].lastSeenAt = Date.now();
    const result = submitWord(room, seat, word);
    this.broadcast(room.code);
    return { ...result, state: projectRoomForSeat(room, seat) };
  }

  saveReason(code, token, roundIndex, reason) {
    const room = this.getRoomOrThrow(code);
    const seat = this.authenticate(room, token);
    room.players[seat].lastSeenAt = Date.now();
    const result = saveReason(room, seat, roundIndex, reason);
    this.broadcast(room.code);
    return { ...result, state: projectRoomForSeat(room, seat) };
  }

  readyNext(code, token, reason) {
    const room = this.getRoomOrThrow(code);
    const seat = this.authenticate(room, token);
    room.players[seat].lastSeenAt = Date.now();
    const result = markReadyNext(room, seat, reason);
    this.broadcast(room.code);
    return { ...result, state: projectRoomForSeat(room, seat) };
  }

  playAgain(code, token) {
    const room = this.getRoomOrThrow(code);
    const seat = this.authenticate(room, token);
    room.players[seat].lastSeenAt = Date.now();
    const result = requestPlayAgain(room, seat);
    this.broadcast(room.code);
    return { ...result, state: projectRoomForSeat(room, seat) };
  }

  subscribe(code, token, send, close) {
    const room = this.getRoomOrThrow(code);
    const seat = this.authenticate(room, token);
    room.players[seat].lastSeenAt = Date.now();

    const sub = { seat, send, close };
    let set = this.subscribers.get(room.code);
    if (!set) {
      set = new Set();
      this.subscribers.set(room.code, set);
    }
    set.add(sub);

    // Send immediate initial state snapshot
    send('state', projectRoomForSeat(room, seat));

    return () => {
      set.delete(sub);
    };
  }

  broadcast(code) {
    const room = this.rooms.get(code);
    const subs = this.subscribers.get(code);
    if (!room || !subs || subs.size === 0) return;

    for (const sub of subs) {
      try {
        sub.send('state', projectRoomForSeat(room, sub.seat));
      } catch {
        subs.delete(sub);
      }
    }
  }

  authenticate(room, token) {
    const seat = getSeatByToken(room, token);
    if (seat === -1) {
      throw new GameError('无法识别你的房间身份，请重新加入', 'UNAUTHORIZED', 401);
    }
    return seat;
  }

  cleanup() {
    const now = Date.now();
    for (const [code, room] of this.rooms.entries()) {
      if (now - room.updatedAt > ROOM_TTL_MS) {
        const subs = this.subscribers.get(code);
        if (subs) {
          for (const sub of subs) {
            try {
              sub.close();
            } catch {
              // ignore
            }
          }
          this.subscribers.delete(code);
        }
        this.rooms.delete(code);
      }
    }
  }

  destroy() {
    clearInterval(this.cleanupTimer);
    for (const subs of this.subscribers.values()) {
      for (const sub of subs) {
        try {
          sub.close();
        } catch {
          // ignore
        }
      }
    }
    this.subscribers.clear();
    this.rooms.clear();
  }
}
