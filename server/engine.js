import crypto from 'node:crypto';

export const MAX_NICKNAME_LEN = 12;
export const MAX_WORD_LEN = 20;
export const MAX_REASON_LEN = 80;

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Strip leading/trailing whitespace including Chinese full-width spaces.
 */
export function trimWord(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
}

/**
 * Exact text normalization rule:
 * - Strip leading/trailing whitespace (including full-width spaces)
 * - Lowercase ASCII/Unicode letters
 * - No synonym matching whatsoever
 */
export function normalizeWord(raw) {
  return trimWord(raw).toLowerCase();
}

export function trimNickname(raw) {
  return trimWord(raw).replace(/\s+/g, ' ');
}

export function trimReason(raw) {
  return trimWord(raw);
}

export function generateRoomCode(length = 4) {
  let out = '';
  const bytes = crypto.randomBytes(length);
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

export function generateToken() {
  return crypto.randomBytes(18).toString('hex');
}

export function createRoomState(code, hostNickname) {
  const nickname = trimNickname(hostNickname);
  if (!nickname) {
    throw new GameError('请先填写你的昵称', 'INVALID_NICKNAME');
  }
  if ([...nickname].length > MAX_NICKNAME_LEN) {
    throw new GameError(`昵称最多 ${MAX_NICKNAME_LEN} 个字`, 'INVALID_NICKNAME');
  }

  const now = Date.now();
  const hostToken = generateToken();
  return {
    code,
    version: 1,
    createdAt: now,
    updatedAt: now,
    phase: 'waiting', // 'waiting' | 'thinking' | 'reveal' | 'escaped'
    roundIndex: 0,
    players: [
      {
        seat: 0,
        nickname,
        token: hostToken,
        joinedAt: now,
        lastSeenAt: now,
      },
      null,
    ],
    // Current round pending submissions (strictly hidden until both submit)
    pendingWords: [null, null], // each: { display, normalized, submittedAt }
    // History of all revealed rounds
    rounds: [], // each: { roundIndex, words: [d0, d1], normalized: [n0, n1], matched, reasons: [r0, r1], revealedAt }
    // Map of normalizedWord -> first roundIndex where it appeared
    usedWords: new Map(),
    // Post-reveal ready flags for closing doors to enter next round
    readyForNext: [false, false],
    // Post-escape play-again votes
    playAgainVotes: [false, false],
  };
}

export class GameError extends Error {
  constructor(message, code = 'GAME_ERROR', status = 400) {
    super(message);
    this.name = 'GameError';
    this.code = code;
    this.status = status;
  }
}

export function joinRoomState(room, guestNickname) {
  if (room.players[1]) {
    throw new GameError('这个房间已经满员了（最多 2 人）', 'ROOM_FULL', 409);
  }
  const nickname = trimNickname(guestNickname);
  if (!nickname) {
    throw new GameError('请先填写你的昵称', 'INVALID_NICKNAME');
  }
  if ([...nickname].length > MAX_NICKNAME_LEN) {
    throw new GameError(`昵称最多 ${MAX_NICKNAME_LEN} 个字`, 'INVALID_NICKNAME');
  }

  const now = Date.now();
  const guestToken = generateToken();
  room.players[1] = {
    seat: 1,
    nickname,
    token: guestToken,
    joinedAt: now,
    lastSeenAt: now,
  };
  room.phase = 'thinking';
  room.roundIndex = 0;
  room.pendingWords = [null, null];
  room.readyForNext = [false, false];
  room.playAgainVotes = [false, false];
  touchRoom(room, now);
  return { seat: 1, token: guestToken };
}

export function submitWord(room, seat, rawWord) {
  assertSeat(room, seat);
  if (room.phase !== 'thinking') {
    throw new GameError('当前不在闭门想词阶段', 'INVALID_PHASE', 409);
  }
  if (room.pendingWords[seat]) {
    throw new GameError('你本轮已经确认过词了，等待对方开门', 'ALREADY_SUBMITTED', 409);
  }

  const display = trimWord(rawWord);
  if (!display) {
    throw new GameError('写一个词再确认吧', 'EMPTY_WORD');
  }
  if ([...display].length > MAX_WORD_LEN) {
    throw new GameError(`最多输入 ${MAX_WORD_LEN} 个字`, 'WORD_TOO_LONG');
  }

  const normalized = normalizeWord(display);

  // Strict whole-game historical deduplication (includes current prompt pair)
  if (room.usedWords.has(normalized)) {
    const firstRound = room.usedWords.get(normalized);
    const roundLabel = firstRound === 0 ? '起手第 0 轮' : `第 ${firstRound} 轮`;
    throw new GameError(
      `「${display}」在${roundLabel}已经出现过了，换一个全新词吧`,
      'DUPLICATE_WORD',
      400
    );
  }

  const now = Date.now();
  room.pendingWords[seat] = {
    display,
    normalized,
    submittedAt: now,
  };

  let revealed = false;
  let matched = false;

  if (room.pendingWords[0] && room.pendingWords[1]) {
    const w0 = room.pendingWords[0];
    const w1 = room.pendingWords[1];
    matched = w0.normalized === w1.normalized;

    room.rounds.push({
      roundIndex: room.roundIndex,
      words: [w0.display, w1.display],
      normalized: [w0.normalized, w1.normalized],
      matched,
      reasons: [null, null],
      revealedAt: now,
    });

    if (!room.usedWords.has(w0.normalized)) {
      room.usedWords.set(w0.normalized, room.roundIndex);
    }
    if (!room.usedWords.has(w1.normalized)) {
      room.usedWords.set(w1.normalized, room.roundIndex);
    }

    room.pendingWords = [null, null];
    room.readyForNext = [false, false];
    room.phase = matched ? 'escaped' : 'reveal';
    revealed = true;
  }

  touchRoom(room, now);
  return { revealed, matched };
}

export function saveReason(room, seat, roundIndex, rawReason) {
  assertSeat(room, seat);
  const idx = Number(roundIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx >= room.rounds.length) {
    throw new GameError('找不到对应的回合记录', 'INVALID_ROUND');
  }

  // During active game (reveal), only allow editing the current revealed round's reason.
  // After escape, allow editing/adding reason for the final round (or any round).
  if (room.phase === 'reveal' && idx !== room.rounds.length - 1) {
    throw new GameError('只能记录当前刚揭晓这一轮的联想理由', 'INVALID_ROUND', 409);
  }
  if (room.phase !== 'reveal' && room.phase !== 'escaped') {
    throw new GameError('现在还不能填写联想理由', 'INVALID_PHASE', 409);
  }

  const text = trimReason(rawReason);
  if ([...text].length > MAX_REASON_LEN) {
    throw new GameError(`联想理由最多 ${MAX_REASON_LEN} 个字`, 'REASON_TOO_LONG');
  }

  room.rounds[idx].reasons[seat] = text || null;
  touchRoom(room);
  return { saved: true };
}

export function markReadyNext(room, seat, optionalReason) {
  assertSeat(room, seat);
  if (room.phase !== 'reveal') {
    throw new GameError('当前不在开门核对阶段', 'INVALID_PHASE', 409);
  }

  // Optionally save reason in the same request so users never lose typed text
  if (typeof optionalReason === 'string') {
    const text = trimReason(optionalReason);
    if ([...text].length > MAX_REASON_LEN) {
      throw new GameError(`联想理由最多 ${MAX_REASON_LEN} 个字`, 'REASON_TOO_LONG');
    }
    if (text) {
      room.rounds[room.rounds.length - 1].reasons[seat] = text;
    }
  }

  room.readyForNext[seat] = true;
  let advanced = false;

  if (room.readyForNext[0] && room.readyForNext[1]) {
    room.roundIndex += 1;
    room.phase = 'thinking';
    room.pendingWords = [null, null];
    room.readyForNext = [false, false];
    advanced = true;
  }

  touchRoom(room);
  return { advanced };
}

export function requestPlayAgain(room, seat) {
  assertSeat(room, seat);
  if (room.phase !== 'escaped') {
    throw new GameError('本局还未结束，无法开启新一局', 'INVALID_PHASE', 409);
  }

  room.playAgainVotes[seat] = true;
  let restarted = false;

  if (room.playAgainVotes[0] && room.playAgainVotes[1]) {
    room.phase = 'thinking';
    room.roundIndex = 0;
    room.pendingWords = [null, null];
    room.rounds = [];
    room.usedWords = new Map();
    room.readyForNext = [false, false];
    room.playAgainVotes = [false, false];
    restarted = true;
  }

  touchRoom(room);
  return { restarted };
}

export function getSeatByToken(room, token) {
  if (!token) return -1;
  if (room.players[0] && room.players[0].token === token) return 0;
  if (room.players[1] && room.players[1].token === token) return 1;
  return -1;
}

/**
 * Privacy-safe state projection for a specific player seat.
 * Guarantees:
 * 1. Pending words of the other player are NEVER leaked before both submit.
 * 2. Reasons of the other player are NEVER leaked until phase === 'escaped'.
 */
export function projectRoomForSeat(room, seat) {
  const isEscaped = room.phase === 'escaped';
  const otherSeat = seat === 0 ? 1 : 0;

  const latestRound = room.rounds.length > 0 ? room.rounds[room.rounds.length - 1] : null;
  const currentPrompt =
    room.phase === 'thinking' && room.roundIndex > 0 && latestRound
      ? latestRound.words
      : null;

  const myPending = room.pendingWords[seat];
  const otherPending = room.pendingWords[otherSeat];

  return {
    code: room.code,
    version: room.version,
    phase: room.phase,
    roundIndex: room.roundIndex,
    mySeat: seat,
    players: room.players.map((p) =>
      p
        ? {
            seat: p.seat,
            nickname: p.nickname,
            online: Date.now() - p.lastSeenAt < 45_000,
          }
        : null
    ),
    currentPrompt,
    submission: {
      mySubmitted: Boolean(myPending),
      myWord: myPending ? myPending.display : null,
      otherSubmitted: Boolean(otherPending),
    },
    readyForNext: {
      mine: room.readyForNext[seat],
      other: room.readyForNext[otherSeat],
    },
    playAgain: {
      mine: room.playAgainVotes[seat],
      other: room.playAgainVotes[otherSeat],
    },
    // Expose normalized history words so client can give instant validation feedback
    usedWords: Array.from(room.usedWords.entries()).map(([normalized, roundIndex]) => ({
      normalized,
      roundIndex,
    })),
    rounds: room.rounds.map((r) => ({
      roundIndex: r.roundIndex,
      words: r.words,
      matched: r.matched,
      revealedAt: r.revealedAt,
      // Strict anti-spoiler rule: hide opponent reasons until escaped
      reasons: isEscaped
        ? [r.reasons[0], r.reasons[1]]
        : [
            seat === 0 ? r.reasons[0] : null,
            seat === 1 ? r.reasons[1] : null,
          ],
      myReasonSaved: Boolean(r.reasons[seat]),
    })),
  };
}

function assertSeat(room, seat) {
  if (seat !== 0 && seat !== 1) {
    throw new GameError('身份验证失败，请重新进入房间', 'UNAUTHORIZED', 401);
  }
  if (!room.players[seat]) {
    throw new GameError('玩家不在房间中', 'UNAUTHORIZED', 401);
  }
}

function touchRoom(room, now = Date.now()) {
  room.version += 1;
  room.updatedAt = now;
}
