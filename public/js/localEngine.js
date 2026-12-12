export const MAX_NICKNAME_LEN = 12;
export const MAX_WORD_LEN = 20;
export const MAX_REASON_LEN = 80;

export function trimWord(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
}

export function normalizeWord(raw) {
  return trimWord(raw).toLowerCase();
}

export class LocalPassAndPlayGame {
  constructor(nick0, nick1) {
    this.players = [
      { seat: 0, nickname: trimWord(nick0), online: true },
      { seat: 1, nickname: trimWord(nick1), online: true },
    ];
    this.reset();
  }

  reset() {
    this.version = 1;
    this.phase = 'handoff'; // 'handoff' | 'thinking' | 'reveal' | 'escaped'
    this.activeSeat = 0;
    this.roundIndex = 0;
    this.pendingWords = [null, null];
    this.rounds = [];
    this.usedWords = new Map();
  }

  beginSeatInput() {
    if (this.phase !== 'handoff') return;
    this.phase = 'thinking';
    this.version += 1;
  }

  submitCurrentSeatWord(rawWord) {
    if (this.phase !== 'thinking') {
      throw new Error('当前不在输入阶段');
    }
    const display = trimWord(rawWord);
    if (!display) {
      throw new Error('写一个词再确认吧');
    }
    if ([...display].length > MAX_WORD_LEN) {
      throw new Error(`最多输入 ${MAX_WORD_LEN} 个字`);
    }

    const normalized = normalizeWord(display);
    if (this.usedWords.has(normalized)) {
      const firstRound = this.usedWords.get(normalized);
      const roundLabel = firstRound === 0 ? '起手第 0 轮' : `第 ${firstRound} 轮`;
      throw new Error(`「${display}」在${roundLabel}已经出现过了，换一个全新词吧`);
    }

    this.pendingWords[this.activeSeat] = { display, normalized };

    if (this.activeSeat === 0) {
      this.activeSeat = 1;
      this.phase = 'handoff';
      this.version += 1;
      return { revealed: false, matched: false };
    }

    // Both submitted -> reveal!
    const w0 = this.pendingWords[0];
    const w1 = this.pendingWords[1];
    const matched = w0.normalized === w1.normalized;

    this.rounds.push({
      roundIndex: this.roundIndex,
      words: [w0.display, w1.display],
      normalized: [w0.normalized, w1.normalized],
      matched,
      reasons: [null, null],
      revealedAt: Date.now(),
    });

    if (!this.usedWords.has(w0.normalized)) {
      this.usedWords.set(w0.normalized, this.roundIndex);
    }
    if (!this.usedWords.has(w1.normalized)) {
      this.usedWords.set(w1.normalized, this.roundIndex);
    }

    this.pendingWords = [null, null];
    this.phase = matched ? 'escaped' : 'reveal';
    this.version += 1;
    return { revealed: true, matched };
  }

  saveReason(seat, roundIndex, rawReason) {
    const idx = Number(roundIndex);
    if (!this.rounds[idx]) return;
    const text = trimWord(rawReason);
    if ([...text].length > MAX_REASON_LEN) {
      throw new Error(`联想理由最多 ${MAX_REASON_LEN} 个字`);
    }
    this.rounds[idx].reasons[seat] = text || null;
    this.version += 1;
  }

  nextRound() {
    if (this.phase !== 'reveal') return;
    this.roundIndex += 1;
    this.activeSeat = 0;
    this.phase = 'handoff';
    this.version += 1;
  }

  getState() {
    const latestRound = this.rounds.length > 0 ? this.rounds[this.rounds.length - 1] : null;
    const currentPrompt =
      (this.phase === 'handoff' || this.phase === 'thinking') && this.roundIndex > 0 && latestRound
        ? latestRound.words
        : null;

    return {
      mode: 'local',
      version: this.version,
      phase: this.phase,
      activeSeat: this.activeSeat,
      roundIndex: this.roundIndex,
      players: this.players,
      currentPrompt,
      usedWords: Array.from(this.usedWords.entries()).map(([normalized, roundIndex]) => ({
        normalized,
        roundIndex,
      })),
      rounds: this.rounds.map((r) => ({
        roundIndex: r.roundIndex,
        words: r.words,
        matched: r.matched,
        revealedAt: r.revealedAt,
        // Keep reasons hidden until escaped
        reasons: this.phase === 'escaped' ? [r.reasons[0], r.reasons[1]] : [null, null],
        reasonSavedFlags: [Boolean(r.reasons[0]), Boolean(r.reasons[1])],
      })),
    };
  }
}
