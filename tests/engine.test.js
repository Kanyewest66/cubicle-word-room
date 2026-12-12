import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  createRoomState,
  joinRoomState,
  markReadyNext,
  normalizeWord,
  projectRoomForSeat,
  requestPlayAgain,
  saveReason,
  submitWord,
} from '../server/engine.js';
import { createAppServer } from '../server/httpApp.js';

test('exact text normalization matches case and spaces, never synonyms', () => {
  assert.equal(normalizeWord('Lamp'), normalizeWord('lamp'));
  assert.equal(normalizeWord('灯 '), normalizeWord('灯'));
  assert.equal(normalizeWord('　灯　'), normalizeWord('灯'));
  assert.notEqual(normalizeWord('医生'), normalizeWord('医院'));
});

test('round 0 blind start escapes immediately if both players write the same word', () => {
  const room = createRoomState('ABCD', '阿满');
  joinRoomState(room, '小橘');

  const r0 = submitWord(room, 0, 'Lamp ');
  assert.equal(r0.revealed, false);
  // Privacy check: guest must NOT see host pending word before submitting
  const guestMidView = projectRoomForSeat(room, 1);
  assert.equal(guestMidView.submission.otherSubmitted, true);
  assert.equal(guestMidView.submission.myWord, null);
  assert.equal(JSON.stringify(guestMidView).includes('Lamp'), false);

  const r1 = submitWord(room, 1, 'lamp');
  assert.equal(r1.revealed, true);
  assert.equal(r1.matched, true);
  assert.equal(room.phase, 'escaped');
});

test('multi-round flow enforces whole-game dedup and anti-spoiler hidden reasons until escape', () => {
  const room = createRoomState('WXYZ', '甲');
  joinRoomState(room, '乙');

  // Round 0: different words -> reveal
  submitWord(room, 0, '医生');
  submitWord(room, 1, '医院');
  assert.equal(room.phase, 'reveal');

  // Both save reasons during reveal -> neither can see the other's reason yet!
  saveReason(room, 0, 0, '我刚去体检完');
  saveReason(room, 1, 0, '路过门诊大楼');

  const view0BeforeEscape = projectRoomForSeat(room, 0);
  const view1BeforeEscape = projectRoomForSeat(room, 1);
  assert.equal(view0BeforeEscape.rounds[0].reasons[0], '我刚去体检完');
  assert.equal(view0BeforeEscape.rounds[0].reasons[1], null);
  assert.equal(view1BeforeEscape.rounds[0].reasons[0], null);
  assert.equal(view1BeforeEscape.rounds[0].reasons[1], '路过门诊大楼');

  // Both ready -> automatically advance to Round 1 with Round 0's pair as prompt
  assert.equal(markReadyNext(room, 0).advanced, false);
  assert.equal(markReadyNext(room, 1).advanced, true);
  assert.equal(room.phase, 'thinking');
  assert.equal(room.roundIndex, 1);
  assert.deepEqual(projectRoomForSeat(room, 0).currentPrompt, ['医生', '医院']);

  // Whole-game deduplication blocks repeating current pair OR earlier rounds
  assert.throws(() => submitWord(room, 0, '医生'), /已经出现过了/);
  assert.throws(() => submitWord(room, 1, ' 医院 '), /已经出现过了/);

  // Round 1: new words, different -> reveal, advance WITHOUT filling any reason
  submitWord(room, 0, '白大褂');
  submitWord(room, 1, '听诊器');
  assert.equal(room.phase, 'reveal');
  markReadyNext(room, 0);
  markReadyNext(room, 1);
  assert.equal(room.roundIndex, 2);

  // Round 2: still blocks Round 0 historical words!
  assert.throws(() => submitWord(room, 0, '医生'), /第 0 轮/);
  assert.throws(() => submitWord(room, 1, '白大褂'), /第 1 轮/);

  // Round 2: match without writing any final reason -> escaped!
  submitWord(room, 0, '护士 ');
  submitWord(room, 1, '护士');
  assert.equal(room.phase, 'escaped');

  // Upon escape, ALL hidden reasons from earlier rounds are unlocked for both players!
  const escapedView0 = projectRoomForSeat(room, 0);
  const escapedView1 = projectRoomForSeat(room, 1);
  assert.deepEqual(escapedView0.rounds[0].reasons, ['我刚去体检完', '路过门诊大楼']);
  assert.deepEqual(escapedView1.rounds[0].reasons, ['我刚去体检完', '路过门诊大楼']);
  assert.deepEqual(escapedView0.rounds[2].reasons, [null, null]);

  // Play again requires both votes and clears history
  assert.equal(requestPlayAgain(room, 0).restarted, false);
  assert.equal(requestPlayAgain(room, 1).restarted, true);
  assert.equal(room.phase, 'thinking');
  assert.equal(room.roundIndex, 0);
  assert.equal(room.rounds.length, 0);
  assert.equal(room.usedWords.size, 0);
});

test('HTTP + SSE end-to-end multiplayer flow and clean UI verification', async () => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Home page loads with updated title and NO Xiaohongshu attribution
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('不想到一起就无法走出的房间'));
    assert.equal(html.includes('福贵'), false);
    assert.equal(html.includes('xhslink'), false);

    // 2. Host creates room
    const createRes = await fetch(`${base}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: '一号' }),
    });
    assert.equal(createRes.status, 201);
    const host = await createRes.json();
    assert.equal(host.code.length, 4);

    // 3. Peek room works
    const peekRes = await fetch(`${base}/api/rooms/${host.code}`);
    const peek = await peekRes.json();
    assert.equal(peek.hostNickname, '一号');
    assert.equal(peek.isFull, false);

    // 4. Guest joins room
    const joinRes = await fetch(`${base}/api/rooms/${host.code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: '二号' }),
    });
    assert.equal(joinRes.status, 200);
    const guest = await joinRes.json();
    assert.equal(guest.state.phase, 'thinking');

    // 5. Submit matching words over HTTP API
    await fetch(`${base}/api/rooms/${host.code}/word`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-player-token': host.token },
      body: JSON.stringify({ word: '月亮' }),
    });
    const finishRes = await fetch(`${base}/api/rooms/${host.code}/word`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-player-token': guest.token },
      body: JSON.stringify({ word: '月亮 ' }),
    });
    const finish = await finishRes.json();
    assert.equal(finish.matched, true);
    assert.equal(finish.state.phase, 'escaped');

    // 6. Verify zero attribution strings anywhere in public/
    const publicDir = path.resolve('public');
    const filesToCheck = [
      'index.html',
      'styles.css',
      'js/app.js',
      'js/poster.js',
      'js/localEngine.js',
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(publicDir, rel), 'utf-8');
      assert.equal(content.includes('小红书'), false, `${rel} should not mention attribution`);
      assert.equal(content.includes('福贵'), false, `${rel} should not mention attribution`);
      assert.equal(content.includes('xhslink'), false, `${rel} should not contain source link`);
    }
  } finally {
    server.roomStore.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
