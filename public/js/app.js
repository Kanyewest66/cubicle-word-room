import {
  LocalPassAndPlayGame,
  MAX_NICKNAME_LEN,
  MAX_REASON_LEN,
  MAX_WORD_LEN,
  normalizeWord,
  trimWord,
} from './localEngine.js';
import {
  OnlineRoomConnection,
  clearActiveRoomCode,
  createOnlineRoom,
  getLastActiveRoomCode,
  joinOnlineRoom,
  loadRoomSession,
  peekOnlineRoom,
} from './netClient.js';
import { generateRoutePosterDataUrl } from './poster.js?v=7';
import { soundFX } from './sound.js';

const NICK_STORAGE_KEY = 'cubicle_nickname_v1';
const LOCAL_NICKS_KEY = 'cubicle_local_nicks_v1';

const appShell = document.getElementById('app-shell');
const topBarLeft = document.getElementById('top-bar-left');
const screenRoot = document.getElementById('screen-root');
const soundToggleBtn = document.getElementById('btn-sound-toggle');
const soundIconEl = document.getElementById('sound-icon');
const doorTheater = document.getElementById('door-theater');
const doorNameLeft = document.getElementById('door-name-left');
const doorNameRight = document.getElementById('door-name-right');
const countdownDigit = document.getElementById('countdown-digit');
const countdownCaption = document.getElementById('countdown-caption');
const modalRoot = document.getElementById('modal-root');
const toastRoot = document.getElementById('toast-root');

const state = {
  screen: 'home', // 'home' | 'create' | 'join' | 'local-setup' | 'online' | 'local'
  joinPrefillCode: '',
  joinHostName: '',
  conn: null,
  connStatus: 'live', // 'live' | 'polling'
  onlineState: null,
  localGame: null,
  // Track draft inputs across live updates so typing is never clobbered
  draftWord: '',
  draftReason: '',
  draftReasonRound: -1,
  draftFinalReason: '',
  localWordMasked: true,
  // Track animation playback
  prevPhase: null,
  prevRoundIndex: -1,
  animatedRevealKeys: new Set(),
  isAnimatingDoor: false,
  lastRenderSignature: '',
};

/* ==================== INITIALIZATION ==================== */
init();

async function init() {
  renderSoundIcon();
  soundToggleBtn.addEventListener('click', () => {
    soundFX.toggleMute();
    renderSoundIcon();
  });

  // Unlock WebAudio on first user tap anywhere (iOS Safari / WeChat)
  document.addEventListener(
    'pointerdown',
    () => {
      if (!soundFX.isMuted()) soundFX.ensureContext();
    },
    { once: true, passive: true }
  );

  // Check invite link ?room=XXXX or active session auto-reconnect
  const params = new URLSearchParams(window.location.search);
  const urlRoom = (params.get('room') || '').trim().toUpperCase();

  if (urlRoom && /^[A-Z0-9]{4}$/.test(urlRoom)) {
    const saved = loadRoomSession(urlRoom);
    if (saved?.token) {
      const ok = await tryReconnectOnline(urlRoom, saved.token);
      if (ok) return;
    }
    state.joinPrefillCode = urlRoom;
    try {
      const info = await peekOnlineRoom(urlRoom);
      state.joinHostName = info.hostNickname || '';
    } catch {
      // Room might not exist yet; user will see clear message if they submit
    }
    navigate('join');
    return;
  }

  const lastCode = getLastActiveRoomCode();
  if (lastCode) {
    const saved = loadRoomSession(lastCode);
    if (saved?.token) {
      const ok = await tryReconnectOnline(lastCode, saved.token);
      if (ok) return;
    }
    clearActiveRoomCode();
  }

  navigate('home');
}

async function tryReconnectOnline(code, token) {
  try {
    const conn = new OnlineRoomConnection(code, token, handleOnlineState, handleConnStatus);
    const snapshot = await conn.fetchState();
    state.conn = conn;
    state.onlineState = snapshot;
    // Mark already-revealed round as animated so refresh doesn't replay old 321
    if (snapshot.rounds.length > 0 && (snapshot.phase === 'reveal' || snapshot.phase === 'escaped')) {
      const last = snapshot.rounds[snapshot.rounds.length - 1];
      state.animatedRevealKeys.add(makeRevealKey('online', last));
    }
    state.prevPhase = snapshot.phase;
    state.prevRoundIndex = snapshot.roundIndex;
    state.screen = 'online';
    conn.lastVersion = snapshot.version;
    conn.start();
    updateUrlRoom(code);
    render(true);
    showToast(`已自动回到房间 ${code}`);
    return true;
  } catch {
    return false;
  }
}

function handleConnStatus(status, message) {
  state.connStatus = status;
  if (status === 'lost') {
    showToast(message || '房间已过期或已关闭');
    leaveCurrentSession();
    return;
  }
  renderTopBar();
}

function handleOnlineState(nextState) {
  const prev = state.onlineState;
  const prevPhase = prev?.phase || state.prevPhase;
  const prevRound = prev?.roundIndex ?? state.prevRoundIndex;

  state.onlineState = nextState;

  // Detect brand-new reveal / escape transition -> play 3-2-1 door opening theater!
  if (
    (nextState.phase === 'reveal' || nextState.phase === 'escaped') &&
    nextState.rounds.length > 0
  ) {
    const latest = nextState.rounds[nextState.rounds.length - 1];
    const key = makeRevealKey('online', latest);
    if (!state.animatedRevealKeys.has(key) && prevPhase === 'thinking') {
      state.animatedRevealKeys.add(key);
      state.draftWord = '';
      state.draftReason = '';
      state.draftReasonRound = latest.roundIndex;
      playCountdownAndOpen(nextState.players, latest.matched, () => {
        state.prevPhase = nextState.phase;
        state.prevRoundIndex = nextState.roundIndex;
        render(true);
      });
      return;
    }
  }

  // Detect transition from reveal/escaped -> thinking (closing doors for next round / new game)
  if (nextState.phase === 'thinking' && (prevPhase === 'reveal' || prevPhase === 'escaped')) {
    state.draftWord = '';
    state.draftReason = '';
    state.draftFinalReason = '';
    playDoorClosePulse(nextState.players, () => {
      state.prevPhase = nextState.phase;
      state.prevRoundIndex = nextState.roundIndex;
      render(true);
    });
    return;
  }

  // Sync own saved reason if entering reveal
  if (nextState.phase === 'reveal' && nextState.rounds.length > 0) {
    const latest = nextState.rounds[nextState.rounds.length - 1];
    if (state.draftReasonRound !== latest.roundIndex) {
      state.draftReasonRound = latest.roundIndex;
      state.draftReason = latest.reasons[nextState.mySeat] || '';
    }
  }

  state.prevPhase = nextState.phase;
  state.prevRoundIndex = nextState.roundIndex;
  render(false);
}

/* ==================== NAVIGATION ==================== */
function navigate(screen) {
  state.screen = screen;
  state.lastRenderSignature = '';
  render(true);
}

function leaveCurrentSession() {
  if (state.conn) {
    state.conn.stop();
    state.conn = null;
  }
  state.onlineState = null;
  state.localGame = null;
  state.draftWord = '';
  state.draftReason = '';
  state.draftFinalReason = '';
  state.prevPhase = null;
  state.prevRoundIndex = -1;
  clearActiveRoomCode();
  updateUrlRoom('');
  closeModal();
  navigate('home');
}

function updateUrlRoom(code) {
  try {
    const url = new URL(window.location.href);
    if (code) url.searchParams.set('room', code);
    else url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());
  } catch {
    // ignore
  }
}

/* ==================== DOOR THEATER ANIMATIONS ==================== */
function makeRevealKey(mode, roundObj) {
  return `${mode}:${roundObj.roundIndex}:${roundObj.revealedAt}`;
}

async function playCountdownAndOpen(players, matched, onRenderUnderneath) {
  if (state.isAnimatingDoor) {
    onRenderUnderneath();
    return;
  }
  state.isAnimatingDoor = true;

  doorNameLeft.textContent = players?.[0]?.nickname || '左隔间';
  doorNameRight.textContent = players?.[1]?.nickname || '右隔间';
  countdownCaption.textContent = '打开隔间门';

  // Close doors instantly onto screen
  doorTheater.className = 'door-theater closed';
  soundFX.playDoorClose();
  await sleep(280);

  // Run 3 -> 2 -> 1 countdown
  doorTheater.className = 'door-theater countdown';
  for (const step of [3, 2, 1]) {
    countdownDigit.textContent = String(step);
    countdownDigit.classList.remove('pop');
    // Force reflow for crisp bounce animation
    void countdownDigit.offsetWidth;
    countdownDigit.classList.add('pop');
    soundFX.playCountdownTick(step);
    await sleep(620);
  }

  // Render the reveal / escape screen underneath the closed doors
  onRenderUnderneath();
  await sleep(60);

  // Swing cubicle doors wide open!
  doorTheater.className = 'door-theater opening';
  if (matched) {
    soundFX.playEscapeChord();
    if (navigator.vibrate) navigator.vibrate([40, 40, 90]);
  } else {
    soundFX.playDoorOpen();
    if (navigator.vibrate) navigator.vibrate(25);
  }

  await sleep(660);
  doorTheater.className = 'door-theater hidden';
  state.isAnimatingDoor = false;
}

async function playDoorClosePulse(players, onSwitch) {
  if (state.isAnimatingDoor) {
    onSwitch();
    return;
  }
  state.isAnimatingDoor = true;
  doorNameLeft.textContent = players?.[0]?.nickname || '左隔间';
  doorNameRight.textContent = players?.[1]?.nickname || '右隔间';
  doorTheater.className = 'door-theater';
  void doorTheater.offsetWidth;
  doorTheater.className = 'door-theater closed';
  soundFX.playDoorClose();
  await sleep(420);
  onSwitch();
  await sleep(120);
  doorTheater.className = 'door-theater opening';
  await sleep(440);
  doorTheater.className = 'door-theater hidden';
  state.isAnimatingDoor = false;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ==================== RENDERING ORCHESTRATION ==================== */
function render(force = false) {
  const isHome = state.screen === 'home';
  const activeGame =
    state.screen === 'online'
      ? state.onlineState
      : state.screen === 'local'
      ? state.localGame?.getState()
      : null;
  const isEscaped = activeGame?.phase === 'escaped';

  appShell.classList.toggle('show-scallop', isHome);
  appShell.classList.toggle('theme-pink', Boolean(isEscaped));
  renderTopBar();

  // Compute structural signature so background polls never wipe focused inputs!
  const sig = computeRenderSignature(activeGame);
  if (!force && sig === state.lastRenderSignature) {
    patchDynamicElements(activeGame);
    return;
  }
  state.lastRenderSignature = sig;

  if (state.screen === 'home') {
    renderHome();
  } else if (state.screen === 'create') {
    renderCreateScreen();
  } else if (state.screen === 'join') {
    renderJoinScreen();
  } else if (state.screen === 'local-setup') {
    renderLocalSetupScreen();
  } else if (state.screen === 'online' && state.onlineState) {
    renderOnlineGame(state.onlineState);
  } else if (state.screen === 'local' && state.localGame) {
    renderLocalGame(state.localGame.getState());
  }
}

function computeRenderSignature(game) {
  if (!game) return state.screen;
  if (state.screen === 'online') {
    return [
      'online',
      game.phase,
      game.roundIndex,
      game.players[1] ? '2p' : '1p',
      game.submission.mySubmitted ? 'sub1' : 'sub0',
      game.readyForNext.mine ? 'r1' : 'r0',
      game.playAgain.mine ? 'pa1' : 'pa0',
      game.rounds.length,
    ].join('|');
  }
  return [
    'local',
    game.phase,
    game.roundIndex,
    game.activeSeat,
    game.rounds.length,
    game.version,
  ].join('|');
}

function patchDynamicElements(game) {
  if (state.screen !== 'online' || !game) return;

  // Update opponent submitted indicator without touching active word input
  const oppDot = document.getElementById('opp-status-dot');
  const oppHint = document.getElementById('opp-thinking-hint');
  if (oppDot) {
    oppDot.classList.toggle('locked', Boolean(game.submission.otherSubmitted));
  }
  if (oppHint) {
    const oppName = game.players[game.mySeat === 0 ? 1 : 0]?.nickname || '对方';
    oppHint.textContent = game.submission.otherSubmitted
      ? `「${oppName}」已锁门，等你确认后 321 开门`
      : `「${oppName}」正在隔壁隔间思考中…`;
  }

  // Update opponent ready-for-next indicator during reveal
  const readyHint = document.getElementById('reveal-ready-hint');
  if (readyHint) {
    const oppName = game.players[game.mySeat === 0 ? 1 : 0]?.nickname || '对方';
    if (game.readyForNext.mine) {
      readyHint.textContent = `你已准备好关门，等待「${oppName}」点击继续…`;
    } else if (game.readyForNext.other) {
      readyHint.textContent = `「${oppName}」已准备好关门，等你一起进下一轮`;
    } else {
      readyHint.textContent = '两边都点「关上隔间门」后一起进入下一轮';
    }
  }

  // Update escape timeline live if opponent adds their final round reason or votes play-again
  const timelineMount = document.getElementById('escape-timeline-mount');
  if (timelineMount && game.phase === 'escaped') {
    timelineMount.innerHTML = buildTimelineHtml(game);
  }
  const againBtn = document.getElementById('btn-play-again');
  if (againBtn && game.phase === 'escaped') {
    const oppName = game.players[game.mySeat === 0 ? 1 : 0]?.nickname || '对方';
    if (game.playAgain.mine) {
      againBtn.textContent = `等「${oppName}」确认…`;
    } else if (game.playAgain.other) {
      againBtn.textContent = '对方想再来一局！点此开始';
    } else {
      againBtn.textContent = '再来一局';
    }
  }
}

function renderSoundIcon() {
  const muted = soundFX.isMuted();
  soundToggleBtn.classList.toggle('muted', muted);
  soundIconEl.innerHTML = muted
    ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
    : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
}

function renderTopBar() {
  if (state.screen === 'home') {
    topBarLeft.innerHTML = '';
    return;
  }

  if (state.screen === 'create' || state.screen === 'join' || state.screen === 'local-setup') {
    topBarLeft.innerHTML = `<button type="button" class="mini-pill-btn" id="btn-back-home">← 返回</button>`;
    document.getElementById('btn-back-home').addEventListener('click', () => {
      soundFX.playTap();
      navigate('home');
    });
    return;
  }

  if (state.screen === 'online' && state.onlineState) {
    const dotCls = state.connStatus === 'live' ? 'dot' : 'dot warn';
    topBarLeft.innerHTML = `
      <button type="button" class="mini-pill-btn" id="btn-leave-room">退出</button>
      <span class="room-chip"><span class="${dotCls}"></span>房间 ${escapeHtml(state.onlineState.code)}</span>
    `;
    document.getElementById('btn-leave-room').addEventListener('click', () => {
      soundFX.playTap();
      if (state.onlineState.phase === 'waiting' || state.onlineState.phase === 'escaped') {
        leaveCurrentSession();
      } else {
        openConfirmLeaveModal();
      }
    });
    return;
  }

  if (state.screen === 'local') {
    topBarLeft.innerHTML = `
      <button type="button" class="mini-pill-btn" id="btn-leave-local">退出</button>
      <span class="room-chip"><span class="dot"></span>同设备接力</span>
    `;
    document.getElementById('btn-leave-local').addEventListener('click', () => {
      soundFX.playTap();
      if (state.localGame?.phase === 'escaped') {
        leaveCurrentSession();
      } else {
        openConfirmLeaveModal();
      }
    });
  }
}

/* ==================== SCREEN: HOME ==================== */
function renderHome() {
  screenRoot.innerHTML = `
    <section class="home-screen">
      <div class="hero-header">
        <h1 class="hero-title">
          不想到一起<br />
          <span class="accent-italic">就无法走出</span><br />
          的房间
        </h1>
        <div class="hero-subtitle-pill">
          <span class="pulse-dot"></span>
          <span>321打开隔间门，想到一起才能走出房间</span>
        </div>
      </div>

      <div class="geo-collage">
        <div class="geo-sticker-pink" id="card-join-quick" role="button" tabindex="0">
          <svg viewBox="0 0 140 140" aria-hidden="true">
            <path d="M70 4C81 4 85 18 95 22C105 26 117 17 124 24C131 31 122 43 126 53C130 63 138 66 138 74C138 82 128 87 124 97C120 107 127 118 119 124C111 130 101 122 91 126C81 130 78 138 70 138C62 138 59 130 49 126C39 122 29 130 21 124C13 118 20 107 16 97C12 87 2 82 2 74C2 66 10 63 14 53C18 43 9 31 16 24C23 17 35 26 45 22C55 18 59 4 70 4Z" fill="#F4BDE1"/>
          </svg>
          <div class="geo-content">
            <div class="geo-kicker">JOIN</div>
            <div class="geo-label" style="font-size:17px;">输入房间码</div>
            <div class="geo-sub">推门加入</div>
          </div>
        </div>

        <div class="geo-card-yellow" id="card-create-quick" role="button" tabindex="0">
          <div class="geo-kicker">ONLINE · 2P</div>
          <div class="geo-label" style="font-size:23px;">双人各用手机</div>
          <div class="geo-sub">闭门暗写 · 同步开门</div>
        </div>

        <div class="geo-circle-blue" id="card-local-quick" role="button" tabindex="0">
          <div class="geo-kicker">1 DEVICE</div>
          <div class="geo-label" style="font-size:18px;">同设备接力</div>
          <div class="geo-sub">遮挡输入 · 轮流递机</div>
        </div>

        <div class="geo-note-right">
          无需注册<br />
          起手盲出第一对词<br />
          直到撞进同一个词
        </div>
      </div>

      <div class="home-actions">
        <button type="button" class="btn-black" id="btn-go-create">
          <span>创建双人房间</span>
          <span>→</span>
        </button>
        <div class="home-secondary-row">
          <button type="button" class="btn-outline" id="btn-go-join">房间码加入</button>
          <button type="button" class="btn-outline" id="btn-go-local">同设备轮流玩</button>
        </div>
      </div>
    </section>
  `;

  const goCreate = () => {
    soundFX.playTap();
    navigate('create');
  };
  const goJoin = () => {
    soundFX.playTap();
    state.joinPrefillCode = '';
    state.joinHostName = '';
    navigate('join');
  };
  const goLocal = () => {
    soundFX.playTap();
    navigate('local-setup');
  };

  document.getElementById('btn-go-create').addEventListener('click', goCreate);
  document.getElementById('card-create-quick').addEventListener('click', goCreate);
  document.getElementById('btn-go-join').addEventListener('click', goJoin);
  document.getElementById('card-join-quick').addEventListener('click', goJoin);
  document.getElementById('btn-go-local').addEventListener('click', goLocal);
  document.getElementById('card-local-quick').addEventListener('click', goLocal);
}

/* ==================== SCREEN: CREATE ONLINE ROOM ==================== */
function renderCreateScreen() {
  const savedNick = loadSavedNickname();
  screenRoot.innerHTML = `
    <section class="panel-card" style="margin-top: 12px;">
      <div>
        <h2 class="section-title">创建双人隔间</h2>
        <p class="section-sub">先给自己起个专属昵称，建好房把链接或 4 位房间码发给对方即可开局。</p>
      </div>

      <form id="form-create" style="display:flex;flex-direction:column;gap:14px;">
        <div class="field-group">
          <label class="field-label" for="input-create-nick">
            <span>你的昵称（必填）</span>
            <span class="field-hint">最多 ${MAX_NICKNAME_LEN} 字</span>
          </label>
          <input
            id="input-create-nick"
            class="text-input"
            type="text"
            maxlength="${MAX_NICKNAME_LEN}"
            placeholder="例如：阿满、小橘…"
            value="${escapeAttr(savedNick)}"
            autocomplete="off"
          />
          <div id="create-error" class="inline-error"></div>
        </div>

        <button type="submit" class="btn-black" id="btn-submit-create">
          <span>开启房间，等待对方推门</span>
          <span>→</span>
        </button>
      </form>
    </section>
  `;

  const input = document.getElementById('input-create-nick');
  const errEl = document.getElementById('create-error');
  const submitBtn = document.getElementById('btn-submit-create');

  input.focus();
  document.getElementById('form-create').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nick = trimWord(input.value);
    if (!nick) {
      errEl.textContent = '必须先起一个昵称再进隔间哦';
      input.classList.add('has-error');
      return;
    }
    errEl.textContent = '';
    input.classList.remove('has-error');
    submitBtn.disabled = true;
    soundFX.playTap();

    try {
      saveNickname(nick);
      const created = await createOnlineRoom(nick);
      connectIntoOnlineRoom(created);
    } catch (err) {
      errEl.textContent = err.message || '创建失败，请重试';
      submitBtn.disabled = false;
    }
  });
}

/* ==================== SCREEN: JOIN ONLINE ROOM ==================== */
function renderJoinScreen() {
  const savedNick = loadSavedNickname();
  const hostGreet = state.joinHostName
    ? `「${escapeHtml(state.joinHostName)}」已经在隔间里等你了，填好昵称推门加入吧！`
    : '输入对方发你的 4 位房间码和你的昵称，加入后直接进入第 0 轮起手盲出。';

  screenRoot.innerHTML = `
    <section class="panel-card" style="margin-top: 12px;">
      <div>
        <h2 class="section-title">推门加入房间</h2>
        <p class="section-sub">${hostGreet}</p>
      </div>

      <form id="form-join" style="display:flex;flex-direction:column;gap:14px;">
        <div class="field-group">
          <label class="field-label" for="input-join-code">
            <span>4 位房间码</span>
            <span class="field-hint">不区分大小写</span>
          </label>
          <input
            id="input-join-code"
            class="text-input code-input"
            type="text"
            maxlength="4"
            placeholder="ABCD"
            value="${escapeAttr(state.joinPrefillCode)}"
            autocomplete="off"
          />
        </div>

        <div class="field-group">
          <label class="field-label" for="input-join-nick">
            <span>你的昵称（必填）</span>
            <span class="field-hint">最多 ${MAX_NICKNAME_LEN} 字</span>
          </label>
          <input
            id="input-join-nick"
            class="text-input"
            type="text"
            maxlength="${MAX_NICKNAME_LEN}"
            placeholder="例如：阿圆、阿白…"
            value="${escapeAttr(savedNick)}"
            autocomplete="off"
          />
          <div id="join-error" class="inline-error"></div>
        </div>

        <button type="submit" class="btn-black" id="btn-submit-join">
          <span>推门加入房间</span>
          <span>→</span>
        </button>
      </form>
    </section>
  `;

  const codeInput = document.getElementById('input-join-code');
  const nickInput = document.getElementById('input-join-nick');
  const errEl = document.getElementById('join-error');
  const submitBtn = document.getElementById('btn-submit-join');

  if (!state.joinPrefillCode) codeInput.focus();
  else nickInput.focus();

  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  });

  document.getElementById('form-join').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = codeInput.value.trim().toUpperCase();
    const nick = trimWord(nickInput.value);
    if (code.length !== 4) {
      errEl.textContent = '请输入完整的 4 位房间码';
      codeInput.focus();
      return;
    }
    if (!nick) {
      errEl.textContent = '必须先起一个昵称再进隔间哦';
      nickInput.focus();
      return;
    }

    errEl.textContent = '';
    submitBtn.disabled = true;
    soundFX.playTap();

    try {
      saveNickname(nick);
      const joined = await joinOnlineRoom(code, nick);
      connectIntoOnlineRoom(joined);
    } catch (err) {
      errEl.textContent = err.message || '加入房间失败';
      submitBtn.disabled = false;
    }
  });
}

function connectIntoOnlineRoom(sessionData) {
  if (state.conn) state.conn.stop();
  state.onlineState = sessionData.state;
  state.prevPhase = sessionData.state.phase;
  state.prevRoundIndex = sessionData.state.roundIndex;
  state.draftWord = '';
  state.draftReason = '';
  state.draftFinalReason = '';
  state.animatedRevealKeys.clear();

  const conn = new OnlineRoomConnection(
    sessionData.code,
    sessionData.token,
    handleOnlineState,
    handleConnStatus
  );
  conn.lastVersion = sessionData.state.version;
  state.conn = conn;
  state.screen = 'online';
  updateUrlRoom(sessionData.code);
  conn.start();
  render(true);
}

/* ==================== SCREEN: LOCAL SETUP ==================== */
function renderLocalSetupScreen() {
  const [n0, n1] = loadLocalNicknames();
  screenRoot.innerHTML = `
    <section class="panel-card" style="margin-top: 12px;">
      <div>
        <h2 class="section-title">同设备轮流接力</h2>
        <p class="section-sub">两位玩家各起一个昵称，交接时整屏防偷看，两人都锁门后一起 321 开门。</p>
      </div>

      <form id="form-local-setup" style="display:flex;flex-direction:column;gap:14px;">
        <div class="field-group">
          <label class="field-label" for="input-local-0">
            <span>左隔间玩家昵称（粉色）</span>
            <span class="field-hint">必填</span>
          </label>
          <input
            id="input-local-0"
            class="text-input"
            type="text"
            maxlength="${MAX_NICKNAME_LEN}"
            placeholder="输入第一位昵称"
            value="${escapeAttr(n0)}"
            autocomplete="off"
          />
        </div>

        <div class="field-group">
          <label class="field-label" for="input-local-1">
            <span>右隔间玩家昵称（蓝色）</span>
            <span class="field-hint">必填</span>
          </label>
          <input
            id="input-local-1"
            class="text-input"
            type="text"
            maxlength="${MAX_NICKNAME_LEN}"
            placeholder="输入第二位昵称"
            value="${escapeAttr(n1)}"
            autocomplete="off"
          />
          <div id="local-setup-error" class="inline-error"></div>
        </div>

        <button type="submit" class="btn-black">
          <span>进入隔间，开始第 0 轮</span>
          <span>→</span>
        </button>
      </form>
    </section>
  `;

  document.getElementById('form-local-setup').addEventListener('submit', (e) => {
    e.preventDefault();
    const p0 = trimWord(document.getElementById('input-local-0').value);
    const p1 = trimWord(document.getElementById('input-local-1').value);
    const errEl = document.getElementById('local-setup-error');

    if (!p0 || !p1) {
      errEl.textContent = '两位玩家都需要起一个昵称哦';
      return;
    }
    errEl.textContent = '';
    saveLocalNicknames(p0, p1);
    soundFX.playDoorClose();
    state.localGame = new LocalPassAndPlayGame(p0, p1);
    state.draftWord = '';
    state.localWordMasked = true;
    state.screen = 'local';
    render(true);
  });
}

/* ==================== SCREEN: ONLINE GAMEPLAY ==================== */
function renderOnlineGame(g) {
  if (g.phase === 'waiting') {
    renderOnlineWaiting(g);
    return;
  }
  if (g.phase === 'thinking') {
    renderOnlineThinking(g);
    return;
  }
  if (g.phase === 'reveal') {
    renderOnlineReveal(g);
    return;
  }
  if (g.phase === 'escaped') {
    renderEscapedScreen(g, 'online');
  }
}

function renderOnlineWaiting(g) {
  const inviteUrl = `${window.location.origin}/?room=${encodeURIComponent(g.code)}`;
  screenRoot.innerHTML = `
    <section class="panel-card" style="margin-top: 8px;">
      <div>
        <h2 class="section-title">隔间已备好，等你拉人</h2>
        <p class="section-sub">把邀请链接或房间码发给对方。对方填好昵称进来后，自动开始第 0 轮盲出起点！</p>
      </div>

      <div class="lobby-code-card">
        <div class="lobby-code-label">ROOM CODE</div>
        <div class="lobby-code-digits">${escapeHtml(g.code)}</div>
        <div class="geo-sub">房主：${escapeHtml(g.players[0]?.nickname || '')}</div>
      </div>

      <div class="waiting-pulse">正在等另一位推门进来…</div>

      <button type="button" class="btn-black" id="btn-copy-link">
        <span>一键复制邀请链接</span>
        <span>→</span>
      </button>
      <button type="button" class="btn-outline" id="btn-copy-code">仅复制 4 位房间码</button>
    </section>
  `;

  document.getElementById('btn-copy-link').addEventListener('click', () => {
    soundFX.playTap();
    copyText(inviteUrl, '邀请链接已复制，直接发微信给对方吧！');
  });
  document.getElementById('btn-copy-code').addEventListener('click', () => {
    soundFX.playTap();
    copyText(g.code, `房间码 ${g.code} 已复制`);
  });
}

function renderOnlineThinking(g) {
  const mySeat = g.mySeat;
  const oppSeat = mySeat === 0 ? 1 : 0;
  const p0 = g.players[0];
  const p1 = g.players[1];
  const oppName = g.players[oppSeat]?.nickname || '对方';
  const myLocked = g.submission.mySubmitted;
  const oppLocked = g.submission.otherSubmitted;

  screenRoot.innerHTML = `
    <section class="game-screen">
      ${buildRoundStripHtml(g)}
      ${buildPlayersBannerHtml(
        p0,
        p1,
        mySeat === 0 ? myLocked : oppLocked,
        mySeat === 1 ? myLocked : oppLocked,
        mySeat
      )}
      ${buildCurrentPromptHtml(g)}

      ${
        myLocked
          ? `
            <div class="locked-wait-box">
              <div class="cubicle-badge">已关门锁词 ✓</div>
              <div class="locked-my-word">${escapeHtml(g.submission.myWord || '')}</div>
              <div id="opp-thinking-hint" style="font-size:13px;font-weight:700;color:var(--ink-soft);">
                ${
                  oppLocked
                    ? `「${escapeHtml(oppName)}」已锁门，即将 321 开门…`
                    : `「${escapeHtml(oppName)}」正在隔壁隔间思考中…`
                }
              </div>
              <div style="font-size:12px;color:var(--ink-muted);">双方都提交前，彼此完全看不到答案</div>
            </div>
          `
          : `
            <form class="cubicle-card" id="form-online-word">
              <div class="cubicle-header">
                <span class="cubicle-badge">闭门思过中 · 对方看不到</span>
                <span id="opp-thinking-hint" style="font-size:12px;font-weight:700;color:var(--ink-soft);">
                  ${oppLocked ? `「${escapeHtml(oppName)}」已锁门 ✓` : `「${escapeHtml(oppName)}」思考中…`}
                </span>
              </div>

              <div class="field-group">
                <input
                  id="input-online-word"
                  class="text-input word-input"
                  type="text"
                  maxlength="${MAX_WORD_LEN}"
                  placeholder="${g.roundIndex === 0 ? '写下你的起手词…' : '看着上面一对词，想一个新词…'}"
                  value="${escapeAttr(state.draftWord)}"
                  autocomplete="off"
                />
                <div id="word-error" class="inline-error"></div>
              </div>

              <button type="submit" class="btn-black" id="btn-submit-word">
                <span>锁门确认</span>
                <span>→</span>
              </button>
            </form>
          `
      }
    </section>
  `;

  bindHistoryWordsButton(g);

  if (!myLocked) {
    const input = document.getElementById('input-online-word');
    const errEl = document.getElementById('word-error');
    const submitBtn = document.getElementById('btn-submit-word');

    const checkDup = () => {
      state.draftWord = input.value;
      const dup = findDuplicateRound(g.usedWords, input.value);
      if (dup !== null) {
        const label = dup === 0 ? '起手第 0 轮' : `第 ${dup} 轮`;
        errEl.textContent = `「${trimWord(input.value)}」在${label}已经出现过了，换一个全新词吧`;
        input.classList.add('has-error');
      } else {
        errEl.textContent = '';
        input.classList.remove('has-error');
      }
    };

    input.addEventListener('input', checkDup);
    if (state.draftWord) checkDup();

    document.getElementById('form-online-word').addEventListener('submit', async (e) => {
      e.preventDefault();
      const val = trimWord(input.value);
      if (!val) {
        errEl.textContent = '写一个词再确认吧';
        input.classList.add('has-error');
        return;
      }
      const dup = findDuplicateRound(g.usedWords, val);
      if (dup !== null) {
        checkDup();
        return;
      }

      submitBtn.disabled = true;
      soundFX.playDoorClose();
      try {
        await state.conn.submitWord(val);
        state.draftWord = '';
      } catch (err) {
        errEl.textContent = err.message || '提交失败';
        submitBtn.disabled = false;
      }
    });
  }
}

function renderOnlineReveal(g) {
  const latest = g.rounds[g.rounds.length - 1];
  const mySeat = g.mySeat;
  const oppSeat = mySeat === 0 ? 1 : 0;
  const p0 = g.players[0];
  const p1 = g.players[1];
  const oppName = g.players[oppSeat]?.nickname || '对方';
  const mySavedReason = latest.reasons[mySeat] || '';
  const draftVal = state.draftReasonRound === latest.roundIndex ? state.draftReason : mySavedReason;

  screenRoot.innerHTML = `
    <section class="game-screen">
      ${buildRoundStripHtml(g)}

      <div class="reveal-banner">
        <span class="reveal-banner-title">词不一样！门还得重新关上</span>
        <span class="reveal-banner-tag">第 ${latest.roundIndex} 轮结果</span>
      </div>

      <div class="pair-stage">
        <div class="word-geo-card seat-0">
          <span class="word-geo-owner">${escapeHtml(p0.nickname)}</span>
          <div class="word-geo-text">${escapeHtml(latest.words[0])}</div>
        </div>
        <div class="word-geo-card seat-1">
          <span class="word-geo-owner">${escapeHtml(p1.nickname)}</span>
          <div class="word-geo-text">${escapeHtml(latest.words[1])}</div>
        </div>
      </div>

      <div style="text-align:center;font-size:12px;font-weight:700;color:var(--ink-soft);">
        这两个词将自动成为下一轮的起点，无需手工重填
      </div>

      <div class="reason-box">
        <div class="reason-header">
          <span class="reason-title">记录我的联想理由（选填）</span>
          <span class="secret-pill">${latest.myReasonSaved ? '已私密收起 ✓' : '暂不剧透'}</span>
        </div>
        <textarea
          id="input-online-reason"
          class="textarea-input"
          maxlength="${MAX_REASON_LEN}"
          placeholder="${
            latest.roundIndex === 0
              ? '为什么起手想到这个词？（可不填，走出房间后一起揭晓）'
              : '说说你是怎么从上一对词想到它的？（可不填，走出房间后一起揭晓）'
          }"
        >${escapeHtml(draftVal)}</textarea>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <span style="font-size:11px;color:var(--ink-muted);">现在保存对方看不到，走出房间时一次性全揭晓</span>
          <button type="button" class="mini-pill-btn" id="btn-save-reason" style="height:32px;font-size:12px;">
            收起保存
          </button>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:8px;margin-top:auto;">
        <button type="button" class="btn-black" id="btn-ready-next" ${g.readyForNext.mine ? 'disabled' : ''}>
          <span>${g.readyForNext.mine ? `已就绪，等「${escapeHtml(oppName)}」关门…` : '关上隔间门，进下一轮'}</span>
          ${g.readyForNext.mine ? '' : '<span>→</span>'}
        </button>
        <div id="reveal-ready-hint" style="text-align:center;font-size:12px;font-weight:700;color:var(--ink-soft);">
          ${
            g.readyForNext.mine
              ? `你已准备好关门，等待「${escapeHtml(oppName)}」点击继续…`
              : g.readyForNext.other
              ? `「${escapeHtml(oppName)}」已准备好关门，等你一起进下一轮`
              : '不填理由也能直接进入下一轮'
          }
        </div>
      </div>
    </section>
  `;

  bindHistoryWordsButton(g);

  const reasonInput = document.getElementById('input-online-reason');
  reasonInput.addEventListener('input', () => {
    state.draftReasonRound = latest.roundIndex;
    state.draftReason = reasonInput.value;
  });

  document.getElementById('btn-save-reason').addEventListener('click', async () => {
    soundFX.playTap();
    try {
      await state.conn.saveReason(latest.roundIndex, reasonInput.value);
      showToast(trimWord(reasonInput.value) ? '已私密收起，走出房间后揭晓' : '已清空本轮理由');
    } catch (err) {
      showToast(err.message || '保存失败');
    }
  });

  const nextBtn = document.getElementById('btn-ready-next');
  if (nextBtn) {
    nextBtn.addEventListener('click', async () => {
      soundFX.playTap();
      nextBtn.disabled = true;
      try {
        await state.conn.readyNext(reasonInput.value);
      } catch (err) {
        showToast(err.message || '操作失败');
        nextBtn.disabled = false;
      }
    });
  }
}

/* ==================== SCREEN: LOCAL PASS-AND-PLAY ==================== */
function renderLocalGame(g) {
  if (g.phase === 'handoff') {
    renderLocalHandoff(g);
    return;
  }
  if (g.phase === 'thinking') {
    renderLocalThinking(g);
    return;
  }
  if (g.phase === 'reveal') {
    renderLocalReveal(g);
    return;
  }
  if (g.phase === 'escaped') {
    renderEscapedScreen(g, 'local');
  }
}

function renderLocalHandoff(g) {
  const activePlayer = g.players[g.activeSeat];
  const otherPlayer = g.players[g.activeSeat === 0 ? 1 : 0];

  const handoffSub =
    g.activeSeat === 1
      ? `「${escapeHtml(otherPlayer.nickname)}」已经锁好门了，请避开屏幕不要偷看哦`
      : g.roundIndex > 0
      ? `第 ${g.roundIndex} 轮开始，请「${escapeHtml(otherPlayer.nickname)}」先移开视线`
      : '';

  screenRoot.innerHTML = `
    <section class="game-screen">
      ${buildRoundStripHtml(g)}
      <div class="handoff-stage">
        <div class="handoff-door-art seat-${g.activeSeat}">
          <span class="door-icon-num">${g.activeSeat === 0 ? '左隔间' : '右隔间'}</span>
          <div style="font-size:24px;font-weight:900;padding:0 12px;word-break:break-word;">
            ${escapeHtml(activePlayer.nickname)}
          </div>
        </div>

        <div>
          <h2 class="section-title">请把手机交给「${escapeHtml(activePlayer.nickname)}」</h2>
          ${handoffSub ? `<p class="section-sub">${handoffSub}</p>` : ''}
        </div>

        <button type="button" class="btn-black" id="btn-handoff-ready" style="max-width:320px;">
          <span>我是「${escapeHtml(activePlayer.nickname)}」，关门想词</span>
          <span>→</span>
        </button>
      </div>
    </section>
  `;

  bindHistoryWordsButton(g);
  document.getElementById('btn-handoff-ready').addEventListener('click', () => {
    soundFX.playDoorClose();
    state.localWordMasked = true;
    state.draftWord = '';
    state.localGame.beginSeatInput();
    render(true);
  });
}

function renderLocalThinking(g) {
  const activePlayer = g.players[g.activeSeat];
  const p0 = g.players[0];
  const p1 = g.players[1];

  screenRoot.innerHTML = `
    <section class="game-screen">
      ${buildRoundStripHtml(g)}
      ${buildPlayersBannerHtml(p0, p1, g.activeSeat === 1, false, g.activeSeat)}
      ${buildCurrentPromptHtml(g)}

      <form class="cubicle-card" id="form-local-word">
        <div class="cubicle-header">
          <span class="cubicle-badge">轮到「${escapeHtml(activePlayer.nickname)}」闭门输入</span>
        </div>

        <div class="field-group">
          <input
            id="input-local-word"
            class="text-input word-input"
            type="text"
            maxlength="${MAX_WORD_LEN}"
            placeholder="${g.roundIndex === 0 ? '写下你的起手词…' : '想一个全新词…'}"
            value="${escapeAttr(state.draftWord)}"
            autocomplete="off"
          />
          <div id="local-word-error" class="inline-error"></div>
        </div>

        <button type="submit" class="btn-black">
          <span>${g.activeSeat === 0 ? '锁门藏好，交给下一位' : '锁门确认，321 开门！'}</span>
          <span>→</span>
        </button>
      </form>
    </section>
  `;

  bindHistoryWordsButton(g);

  const input = document.getElementById('input-local-word');
  const errEl = document.getElementById('local-word-error');
  input.focus();

  const checkDup = () => {
    state.draftWord = input.value;
    const dup = findDuplicateRound(g.usedWords, input.value);
    if (dup !== null) {
      const label = dup === 0 ? '起手第 0 轮' : `第 ${dup} 轮`;
      errEl.textContent = `「${trimWord(input.value)}」在${label}已经出现过了，换一个全新词吧`;
      input.classList.add('has-error');
    } else {
      errEl.textContent = '';
      input.classList.remove('has-error');
    }
  };
  input.addEventListener('input', checkDup);

  document.getElementById('form-local-word').addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const result = state.localGame.submitCurrentSeatWord(input.value);
      state.draftWord = '';
      if (result.revealed) {
        playCountdownAndOpen(state.localGame.players, result.matched, () => {
          render(true);
        });
      } else {
        soundFX.playDoorClose();
        render(true);
      }
    } catch (err) {
      errEl.textContent = err.message || '输入无效';
      input.classList.add('has-error');
    }
  });
}

function renderLocalReveal(g) {
  const latest = g.rounds[g.rounds.length - 1];
  const p0 = g.players[0];
  const p1 = g.players[1];

  screenRoot.innerHTML = `
    <section class="game-screen">
      ${buildRoundStripHtml(g)}

      <div class="reveal-banner">
        <span class="reveal-banner-title">词不一样！门还得重新关上</span>
        <span class="reveal-banner-tag">第 ${latest.roundIndex} 轮结果</span>
      </div>

      <div class="pair-stage">
        <div class="word-geo-card seat-0">
          <span class="word-geo-owner">${escapeHtml(p0.nickname)}</span>
          <div class="word-geo-text">${escapeHtml(latest.words[0])}</div>
        </div>
        <div class="word-geo-card seat-1">
          <span class="word-geo-owner">${escapeHtml(p1.nickname)}</span>
          <div class="word-geo-text">${escapeHtml(latest.words[1])}</div>
        </div>
      </div>

      <div style="text-align:center;font-size:12px;font-weight:700;color:var(--ink-soft);">
        这两个词将自动成为下一轮的起点，无需手工重填
      </div>

      <div class="reason-box">
        <div class="reason-header">
          <span class="reason-title">悄悄记下联想理由（选填）</span>
          <span class="secret-pill">防剧透 · 结局揭晓</span>
        </div>
        <div style="font-size:12px;color:var(--ink-muted);">
          点击自己名字私密记一句（保存即收起），不填也能直接进下一轮
        </div>
        <div class="local-reason-row">
          <button type="button" class="btn-soft btn-pink" id="btn-local-reason-0">
            ${escapeHtml(p0.nickname)}${latest.reasonSavedFlags[0] ? ' ✓' : ' 记一句'}
          </button>
          <button type="button" class="btn-soft btn-blue" id="btn-local-reason-1">
            ${escapeHtml(p1.nickname)}${latest.reasonSavedFlags[1] ? ' ✓' : ' 记一句'}
          </button>
        </div>
      </div>

      <button type="button" class="btn-black" id="btn-local-next" style="margin-top:auto;">
        <span>关上隔间门，进下一轮</span>
        <span>→</span>
      </button>
    </section>
  `;

  bindHistoryWordsButton(g);

  document.getElementById('btn-local-reason-0').addEventListener('click', () => {
    soundFX.playTap();
    openLocalReasonModal(0, latest.roundIndex);
  });
  document.getElementById('btn-local-reason-1').addEventListener('click', () => {
    soundFX.playTap();
    openLocalReasonModal(1, latest.roundIndex);
  });
  document.getElementById('btn-local-next').addEventListener('click', () => {
    playDoorClosePulse(state.localGame.players, () => {
      state.localGame.nextRound();
      render(true);
    });
  });
}

/* ==================== SCREEN: ESCAPED & CONVERGING ROUTE ==================== */
function renderEscapedScreen(g, mode) {
  const rounds = g.rounds;
  const finalRound = rounds[rounds.length - 1];
  const meetWord = finalRound ? finalRound.words[0] : '';
  const p0 = g.players[0];
  const p1 = g.players[1];
  const totalRounds = rounds.length;
  const roundBadge = totalRounds === 1 ? '第 0 轮一发撞词！' : `共历时 ${totalRounds} 轮`;

  let finalReasonSection = '';
  if (mode === 'online') {
    const mySeat = g.mySeat;
    const myFinal = finalRound?.reasons?.[mySeat] || '';
    const val = state.draftFinalReason || myFinal;
    finalReasonSection = `
      <div class="reason-box">
        <div class="reason-header">
          <span class="reason-title">补记这一轮的脑回路（选填）</span>
          <span class="secret-pill">实时同步进路线</span>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <input
            id="input-final-reason"
            class="text-input"
            style="height:44px;font-size:14px;font-weight:600;"
            type="text"
            maxlength="${MAX_REASON_LEN}"
            placeholder="说说你是怎么想到「${escapeAttr(meetWord)}」的…"
            value="${escapeAttr(val)}"
          />
          <button type="button" class="mini-pill-btn" id="btn-save-final-reason" style="height:44px;background:var(--ink);color:var(--white);flex-shrink:0;">
            写入
          </button>
        </div>
      </div>
    `;
  } else {
    finalReasonSection = `
      <div class="reason-box">
        <div class="reason-header">
          <span class="reason-title">补记最后一轮脑回路（选填）</span>
          <span class="secret-pill">不填也算走出房间</span>
        </div>
        <div class="local-reason-row">
          <button type="button" class="btn-soft btn-pink" id="btn-final-local-0">
            ${escapeHtml(p0.nickname)} 写一句
          </button>
          <button type="button" class="btn-soft btn-blue" id="btn-final-local-1">
            ${escapeHtml(p1.nickname)} 写一句
          </button>
        </div>
      </div>
    `;
  }

  let againLabel = '再来一局';
  if (mode === 'online') {
    const oppName = g.players[g.mySeat === 0 ? 1 : 0]?.nickname || '对方';
    if (g.playAgain.mine) againLabel = `等「${oppName}」确认…`;
    else if (g.playAgain.other) againLabel = '对方想再来一局！';
  }

  screenRoot.innerHTML = `
    <section class="escape-screen">
      ${buildRoundStripHtml(g)}

      <div class="escape-hero">
        <div class="escape-burst-wrap">
          <svg viewBox="0 0 180 150" aria-hidden="true">
            <path d="M90 6C104 6 110 20 124 23C138 26 152 18 161 28C170 38 162 52 167 64C172 76 178 82 174 94C170 106 156 108 152 120C148 132 150 144 136 146C122 148 112 138 98 141C84 144 76 148 64 143C52 138 46 126 34 122C22 118 10 118 8 104C6 90 18 80 16 66C14 52 8 38 18 28C28 18 42 26 56 23C70 20 76 6 90 6Z" fill="#F6D766"/>
          </svg>
          <div class="escape-word-sub">两条联想汇合</div>
          <div class="escape-word-main">${escapeHtml(meetWord)}</div>
        </div>

        <h2 class="escape-headline">想到一起，走出房间！</h2>

        <div class="escape-stats">
          <span class="stat-chip dark">${roundBadge}</span>
          <span class="stat-chip">${escapeHtml(p0.nickname)} × ${escapeHtml(p1.nickname)}</span>
        </div>
      </div>

      ${finalReasonSection}

      <div class="route-card">
        <div class="route-card-head">
          <span class="route-card-title">从起点到走出房间的路线</span>
          <div class="route-card-legend">
            <span class="legend-dot p0">${escapeHtml(truncateStr(p0.nickname, 6))}</span>
            <span class="legend-dot p1">${escapeHtml(truncateStr(p1.nickname, 6))}</span>
          </div>
        </div>
        <div id="escape-timeline-mount">
          ${buildTimelineHtml(g)}
        </div>
      </div>

      <div class="escape-dock">
        <button type="button" class="dock-btn-primary" id="btn-export-poster">
          <span>保存高清路线海报</span>
        </button>
        <button type="button" class="dock-btn-secondary" id="btn-play-again">
          ${escapeHtml(againLabel)}
        </button>
      </div>
    </section>
  `;

  bindHistoryWordsButton(g);

  if (mode === 'online') {
    const finalInput = document.getElementById('input-final-reason');
    finalInput.addEventListener('input', () => {
      state.draftFinalReason = finalInput.value;
    });
    document.getElementById('btn-save-final-reason').addEventListener('click', async () => {
      soundFX.playTap();
      try {
        await state.conn.saveReason(finalRound.roundIndex, finalInput.value);
        state.draftFinalReason = '';
        showToast('已同步到路线与海报！');
      } catch (err) {
        showToast(err.message || '保存失败');
      }
    });
  } else {
    document.getElementById('btn-final-local-0').addEventListener('click', () => {
      soundFX.playTap();
      openLocalReasonModal(0, finalRound.roundIndex, true);
    });
    document.getElementById('btn-final-local-1').addEventListener('click', () => {
      soundFX.playTap();
      openLocalReasonModal(1, finalRound.roundIndex, true);
    });
  }

  document.getElementById('btn-export-poster').addEventListener('click', () => {
    soundFX.playTap();
    const latestState = mode === 'online' ? state.onlineState : state.localGame.getState();
    openPosterModal(latestState);
  });

  document.getElementById('btn-play-again').addEventListener('click', async () => {
    soundFX.playTap();
    if (mode === 'online') {
      try {
        await state.conn.playAgain();
      } catch (err) {
        showToast(err.message || '操作失败');
      }
    } else {
      playDoorClosePulse(state.localGame.players, () => {
        state.localGame.reset();
        render(true);
      });
    }
  });
}

/* ==================== SHARED UI BUILDERS ==================== */
function buildRoundStripHtml(g) {
  const pills = [];
  const maxRound = Math.max(g.roundIndex, g.rounds.length - 1);
  for (let i = 0; i <= maxRound; i += 1) {
    const r = g.rounds[i];
    let cls = 'round-pill';
    let label = `R${i}`;
    if (r?.matched) {
      cls += ' escaped';
      label = '走出';
    } else if (i === g.roundIndex && g.phase !== 'escaped') {
      cls += ' current';
    }
    pills.push(`<span class="${cls}">${label}</span>`);
  }

  const usedCount = g.usedWords?.length || 0;
  if (usedCount > 0 && g.phase !== 'escaped') {
    pills.push(
      `<button type="button" class="round-pill history-btn" id="btn-show-history">已用词 ${usedCount}</button>`
    );
  }
  return `<div class="round-strip">${pills.join('')}</div>`;
}

function buildPlayersBannerHtml(p0, p1, p0Locked, p1Locked, mySeat) {
  return `
    <div class="players-banner">
      <div class="player-tag seat-0">
        <span id="${mySeat === 1 ? 'opp-status-dot' : ''}" class="status-dot ${p0Locked ? 'locked' : ''}"></span>
        <span class="name-text">${escapeHtml(p0?.nickname || '左隔间')}${mySeat === 0 ? ' (我)' : ''}</span>
      </div>
      <span class="vs-pill">门</span>
      <div class="player-tag seat-1">
        <span class="name-text">${escapeHtml(p1?.nickname || '右隔间')}${mySeat === 1 ? ' (我)' : ''}</span>
        <span id="${mySeat === 0 ? 'opp-status-dot' : ''}" class="status-dot ${p1Locked ? 'locked' : ''}"></span>
      </div>
    </div>
  `;
}

function buildCurrentPromptHtml(g) {
  if (g.roundIndex === 0 || !g.currentPrompt) {
    return `
      <div class="pair-stage">
        <div class="word-geo-card zero-card">
          <div class="geo-kicker">ROUND 0 · BLIND START</div>
          <div class="word-geo-text" style="font-size:21px;margin:2px 0;">起手盲出第一对词</div>
          <div class="geo-sub">两人各自想一个词 · 直接一样就当场走出房间</div>
        </div>
      </div>
    `;
  }

  return `
    <div class="pair-stage">
      <div class="word-geo-card seat-0">
        <span class="word-geo-owner">上轮 · ${escapeHtml(g.players[0]?.nickname || '')}</span>
        <div class="word-geo-text">${escapeHtml(g.currentPrompt[0])}</div>
      </div>
      <div class="word-geo-card seat-1">
        <span class="word-geo-owner">上轮 · ${escapeHtml(g.players[1]?.nickname || '')}</span>
        <div class="word-geo-text">${escapeHtml(g.currentPrompt[1])}</div>
      </div>
    </div>
  `;
}

function buildTimelineHtml(g) {
  return `
    <div class="timeline-list">
      ${g.rounds
        .map((r) => {
          const r0 = r.reasons?.[0];
          const r1 = r.reasons?.[1];
          return `
            <div class="timeline-row ${r.matched ? 'is-final' : ''}">
              <div class="timeline-cell seat-0">
                <div class="timeline-word-row">
                  <span class="timeline-dot seat-0"></span>
                  <div class="timeline-word">${escapeHtml(r.words[0])}</div>
                </div>
                ${r0 ? `<div class="timeline-reason">${escapeHtml(r0)}</div>` : ''}
              </div>
              <div class="timeline-node ${r.matched ? 'matched' : ''}">
                ${r.matched ? '同频' : `R${r.roundIndex}`}
              </div>
              <div class="timeline-cell seat-1">
                <div class="timeline-word-row">
                  <div class="timeline-word">${escapeHtml(r.words[1])}</div>
                  <span class="timeline-dot seat-1"></span>
                </div>
                ${r1 ? `<div class="timeline-reason">${escapeHtml(r1)}</div>` : ''}
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

/* ==================== MODALS ==================== */
function bindHistoryWordsButton(g) {
  const btn = document.getElementById('btn-show-history');
  if (!btn) return;
  btn.addEventListener('click', () => {
    soundFX.playTap();
    const words = [];
    const seen = new Set();
    for (const r of g.rounds) {
      for (const w of r.words) {
        const n = normalizeWord(w);
        if (!seen.has(n)) {
          seen.add(n);
          words.push({ display: w, round: r.roundIndex });
        }
      }
    }
    openModal(`
      <h3 class="section-title" style="font-size:20px;">本局已出现过的词（不可重复）</h3>
      <div class="used-words-chips">
        ${words
          .map(
            (w) =>
              `<span class="used-word-chip">R${w.round} · ${escapeHtml(w.display)}</span>`
          )
          .join('')}
      </div>
      <button type="button" class="btn-black" id="btn-close-modal">知道了</button>
    `);
    document.getElementById('btn-close-modal').addEventListener('click', closeModal);
  });
}

function openLocalReasonModal(seat, roundIndex, isEscaped = false) {
  const player = state.localGame.players[seat];
  const existing = state.localGame.rounds[roundIndex]?.reasons?.[seat] || '';
  openModal(`
    <h3 class="section-title" style="font-size:20px;">「${escapeHtml(player.nickname)}」的联想理由</h3>
    <p class="section-sub" style="margin-top:0;">
      ${
        isEscaped
          ? '写下最后一轮的脑回路，会立刻显示在路线图与高清海报里。'
          : '保存后立刻收起防剧透，等你们真正走出房间时再一起揭晓！'
      }
    </p>
    <textarea
      id="modal-local-reason"
      class="textarea-input"
      maxlength="${MAX_REASON_LEN}"
      placeholder="说说你是怎么想到这个词的…（留空则清除）"
    >${escapeHtml(existing)}</textarea>
    <div class="home-secondary-row">
      <button type="button" class="btn-outline" id="btn-cancel-reason">取消</button>
      <button type="button" class="btn-black" id="btn-confirm-reason" style="min-height:48px;">保存收起</button>
    </div>
  `);

  const ta = document.getElementById('modal-local-reason');
  ta.focus();
  document.getElementById('btn-cancel-reason').addEventListener('click', closeModal);
  document.getElementById('btn-confirm-reason').addEventListener('click', () => {
    soundFX.playTap();
    try {
      state.localGame.saveReason(seat, roundIndex, ta.value);
      closeModal();
      render(true);
      showToast(trimWord(ta.value) ? '已私密收起 ✓' : '已清除理由');
    } catch (err) {
      showToast(err.message || '保存失败');
    }
  });
}

function openPosterModal(gameState) {
  const dataUrl = generateRoutePosterDataUrl(gameState);
  openModal(`
    <h3 class="section-title" style="font-size:20px;">相遇路线高清海报</h3>
    <p class="section-sub" style="margin-top:0;">手机或微信内可直接<strong>长按图片保存</strong>，也可点击下方按钮下载 PNG。</p>
    <img src="${dataUrl}" alt="路线海报" class="poster-preview-img" />
    <div class="home-secondary-row">
      <button type="button" class="btn-outline" id="btn-close-poster">关闭</button>
      <a
        href="${dataUrl}"
        download="不想到一起就无法走出的房间-路线.png"
        class="btn-black"
        style="text-decoration:none;min-height:48px;font-size:14px;"
      >下载 PNG</a>
    </div>
  `);
  document.getElementById('btn-close-poster').addEventListener('click', closeModal);
}

function openConfirmLeaveModal() {
  openModal(`
    <h3 class="section-title" style="font-size:20px;">要暂时离开房间吗？</h3>
    <p class="section-sub" style="margin-top:0;">本局还没想到一起走出房间哦，确认要返回首页吗？</p>
    <div class="home-secondary-row">
      <button type="button" class="btn-outline" id="btn-stay-room">留在隔间</button>
      <button type="button" class="btn-black" id="btn-confirm-leave" style="min-height:48px;">返回首页</button>
    </div>
  `);
  document.getElementById('btn-stay-room').addEventListener('click', closeModal);
  document.getElementById('btn-confirm-leave').addEventListener('click', () => {
    soundFX.playTap();
    leaveCurrentSession();
  });
}

function openModal(html) {
  modalRoot.innerHTML = `<div class="modal-sheet">${html}</div>`;
  modalRoot.classList.remove('hidden');
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) closeModal();
  };
}

function closeModal() {
  modalRoot.classList.add('hidden');
  modalRoot.innerHTML = '';
}

/* ==================== UTILITIES ==================== */
function findDuplicateRound(usedWords, raw) {
  const norm = normalizeWord(raw);
  if (!norm || !Array.isArray(usedWords)) return null;
  const hit = usedWords.find((u) => u.normalized === norm);
  return hit ? hit.roundIndex : null;
}

function showToast(msg) {
  const el = document.createElement('div');
  el.className = 'toast-item';
  el.textContent = msg;
  toastRoot.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 2400);
}

async function copyText(text, successMsg) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast(successMsg);
  } catch {
    showToast('请手动长按复制');
  }
}

function loadSavedNickname() {
  try {
    return localStorage.getItem(NICK_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function saveNickname(nick) {
  try {
    localStorage.setItem(NICK_STORAGE_KEY, nick);
  } catch {
    // ignore
  }
}

function loadLocalNicknames() {
  try {
    const raw = localStorage.getItem(LOCAL_NICKS_KEY);
    if (!raw) return ['', ''];
    const parsed = JSON.parse(raw);
    return [parsed[0] || '', parsed[1] || ''];
  } catch {
    return ['', ''];
  }
}

function saveLocalNicknames(n0, n1) {
  try {
    localStorage.setItem(LOCAL_NICKS_KEY, JSON.stringify([n0, n1]));
  } catch {
    // ignore
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/\n/g, ' ');
}

function truncateStr(str, max) {
  const chars = [...String(str || '')];
  return chars.length <= max ? str : `${chars.slice(0, max - 1).join('')}…`;
}
