/**
 * High-DPI Canvas Poster Generator
 * Styled directly after "Colorful Geometric Event UI" (Cream + Pink + Yellow + Blue + Sage,
 * bold editorial typography, scalloped badges, and fine-line converging route timeline).
 * Contains NO external attribution or credits.
 */

const FONT_STACK =
  '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", -apple-system, sans-serif';

export function generateRoutePosterDataUrl(gameState) {
  const players = gameState.players || [];
  const p0Name = players[0]?.nickname || '玩家 A';
  const p1Name = players[1]?.nickname || '玩家 B';
  const rounds = gameState.rounds || [];
  const finalRound = rounds[rounds.length - 1];
  const meetWord = finalRound ? finalRound.words[0] : '';

  const width = 900;
  const paddingX = 56;
  const contentW = width - paddingX * 2;

  // Measure dynamic height of every timeline row first
  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d');

  const cardInnerW = (contentW - 110) / 2 - 48;
  const rowMetrics = rounds.map((r) => {
    const r0Lines = r.reasons?.[0] ? wrapChineseText(mctx, r.reasons[0], cardInnerW, `500 22px ${FONT_STACK}`) : [];
    const r1Lines = r.reasons?.[1] ? wrapChineseText(mctx, r.reasons[1], cardInnerW, `500 22px ${FONT_STACK}`) : [];
    const w0Lines = wrapChineseText(mctx, r.words[0], cardInnerW, `900 32px ${FONT_STACK}`);
    const w1Lines = wrapChineseText(mctx, r.words[1], cardInnerW, `900 32px ${FONT_STACK}`);

    const leftH = 38 + w0Lines.length * 40 + (r0Lines.length ? 22 + r0Lines.length * 30 : 0);
    const rightH = 38 + w1Lines.length * 40 + (r1Lines.length ? 22 + r1Lines.length * 30 : 0);
    const rowH = Math.max(106, leftH, rightH) + (r.matched ? 28 : 0);
    return { w0Lines, w1Lines, r0Lines, r1Lines, rowH };
  });

  const headerH = 540;
  const timelineTitleH = 92;
  const rowsTotalH = rowMetrics.reduce((acc, m) => acc + m.rowH + 22, 0);
  const footerH = 112;
  const totalHeight = Math.max(940, headerH + timelineTitleH + rowsTotalH + footerH + 36);

  const scale = 2; // Crisp Retina 1800px wide PNG
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = totalHeight * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  // 1. Warm Cream Background + Top Blossom Pink Hero Zone
  ctx.fillStyle = '#F6F2E9';
  ctx.fillRect(0, 0, width, totalHeight);

  // Top Pink Rounded Backdrop (Reference Right Screen homage)
  drawRoundedRect(ctx, 26, 26, width - 52, headerH - 36, 46);
  ctx.fillStyle = '#F4BDE1';
  ctx.fill();

  // Top Sage Scallop Wave Accent
  ctx.save();
  ctx.translate(width / 2 - 140, 26);
  ctx.fillStyle = '#9EB873';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(280, 0);
  ctx.lineTo(280, 20);
  ctx.bezierCurveTo(255, 20, 248, 48, 224, 48);
  ctx.bezierCurveTo(202, 48, 198, 24, 178, 28);
  ctx.bezierCurveTo(160, 32, 160, 62, 140, 62);
  ctx.bezierCurveTo(120, 62, 120, 32, 102, 28);
  ctx.bezierCurveTo(82, 24, 78, 48, 56, 48);
  ctx.bezierCurveTo(32, 48, 25, 20, 0, 20);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Soft Blue Circle Decorative Accent (right side inside pink card, clear of title)
  ctx.save();
  ctx.beginPath();
  ctx.arc(width - 96, 232, 66, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(188, 205, 242, 0.72)';
  ctx.fill();
  ctx.restore();

  // Title & Subtitle
  ctx.fillStyle = '#121212';
  ctx.textAlign = 'center';
  ctx.font = `900 42px ${FONT_STACK}`;
  ctx.fillText('不想到一起就无法走出的房间', width / 2, 142);

  // Subtitle pill
  drawPill(ctx, width / 2 - 220, 164, 440, 44, '#121212');
  ctx.fillStyle = '#F6F2E9';
  ctx.font = `700 20px ${FONT_STACK}`;
  ctx.fillText('321打开隔间门 · 想到一起走出房间', width / 2, 193);

  // Giant Yellow Scalloped Flower Burst with Meeting Word
  const burstCx = width / 2;
  const burstCy = 322;
  drawScallopBurst(ctx, burstCx, burstCy, 114, 14, '#F6D766');

  ctx.fillStyle = '#B83B8A';
  ctx.font = `800 18px ${FONT_STACK}`;
  ctx.fillText('成功走出房间', burstCx, burstCy - 30);

  // Dynamically size meeting word to fit burst
  const meetLen = [...meetWord].length;
  const meetFontSize = meetLen <= 4 ? 54 : meetLen <= 7 ? 42 : 32;
  ctx.fillStyle = '#121212';
  ctx.font = `900 ${meetFontSize}px ${FONT_STACK}`;
  ctx.fillText(meetWord, burstCx, burstCy + 22);

  // Summary Chips Row (Players + Round Count)
  const totalSteps = rounds.length;
  const roundSummary =
    totalSteps === 1 ? '第 0 轮一发撞词' : `共经历 ${totalSteps} 轮隔间思考`;
  const chipY = 446;

  drawPill(ctx, 84, chipY, 224, 46, '#FFFFFF');
  ctx.fillStyle = '#B83B8A';
  ctx.beginPath();
  ctx.arc(110, chipY + 23, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#121212';
  ctx.textAlign = 'left';
  ctx.font = `800 21px ${FONT_STACK}`;
  ctx.fillText(truncateText(p0Name, 8), 128, chipY + 31);

  drawPill(ctx, 322, chipY, 256, 46, '#121212');
  ctx.fillStyle = '#F6D766';
  ctx.textAlign = 'center';
  ctx.font = `800 20px ${FONT_STACK}`;
  ctx.fillText(roundSummary, 450, chipY + 30);

  drawPill(ctx, 592, chipY, 224, 46, '#FFFFFF');
  ctx.fillStyle = '#375AA6';
  ctx.beginPath();
  ctx.arc(790, chipY + 23, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#121212';
  ctx.textAlign = 'right';
  ctx.font = `800 21px ${FONT_STACK}`;
  ctx.fillText(truncateText(p1Name, 8), 772, chipY + 31);

  // 2. Fine-Line Converging Route Section
  let cursorY = headerH + 20;

  ctx.textAlign = 'left';
  ctx.fillStyle = '#121212';
  ctx.font = `900 30px ${FONT_STACK}`;
  ctx.fillText('两条联想的汇合路线', paddingX, cursorY + 34);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#7A746C';
  ctx.font = `700 20px ${FONT_STACK}`;
  ctx.fillText('脑回路全揭晓', width - paddingX, cursorY + 34);

  cursorY += timelineTitleH - 16;

  // Vertical central hairline axis
  const axisX = width / 2;
  const axisStartY = cursorY + 26;
  const axisEndY = cursorY + rowsTotalH - 42;
  ctx.save();
  ctx.strokeStyle = 'rgba(18, 18, 18, 0.22)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(axisX, axisStartY);
  ctx.lineTo(axisX, Math.max(axisStartY, axisEndY));
  ctx.stroke();
  ctx.restore();

  const cardW = (contentW - 110) / 2;
  const leftX = paddingX;
  const rightX = width - paddingX - cardW;

  rounds.forEach((r, idx) => {
    const m = rowMetrics[idx];
    const rowY = cursorY;

    // Hatched climax backdrop on final meeting row (Reference Right Screen detail!)
    if (r.matched) {
      ctx.save();
      drawRoundedRect(ctx, paddingX - 16, rowY - 10, contentW + 32, m.rowH + 14, 30);
      ctx.fillStyle = '#F9D9EE';
      ctx.fill();
      ctx.clip();
      ctx.strokeStyle = 'rgba(184, 59, 138, 0.14)';
      ctx.lineWidth = 4;
      for (let x = -totalHeight; x < width + totalHeight; x += 18) {
        ctx.beginPath();
        ctx.moveTo(x, rowY - 16);
        ctx.lineTo(x + 140, rowY + m.rowH + 24);
        ctx.stroke();
      }
      ctx.restore();
    }

    const cardTop = rowY + (r.matched ? 8 : 0);
    const cardH = m.rowH - (r.matched ? 22 : 0);

    // Connecting fine hairlines from cards to center node
    const nodeCy = cardTop + 38;
    ctx.strokeStyle = 'rgba(18, 18, 18, 0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(leftX + cardW, nodeCy);
    ctx.lineTo(axisX - 28, nodeCy);
    ctx.moveTo(axisX + 28, nodeCy);
    ctx.lineTo(rightX, nodeCy);
    ctx.stroke();

    // Left Card (Player 0)
    drawWordCard(ctx, leftX, cardTop, cardW, cardH, {
      accent: '#B83B8A',
      align: 'left',
      wordLines: m.w0Lines,
      reasonLines: m.r0Lines,
      matched: r.matched,
    });

    // Right Card (Player 1)
    drawWordCard(ctx, rightX, cardTop, cardW, cardH, {
      accent: '#375AA6',
      align: 'right',
      wordLines: m.w1Lines,
      reasonLines: m.r1Lines,
      matched: r.matched,
    });

    // Center Round Node Circle
    ctx.save();
    ctx.beginPath();
    ctx.arc(axisX, nodeCy, 28, 0, Math.PI * 2);
    ctx.fillStyle = r.matched ? '#121212' : '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = r.matched ? '#121212' : 'rgba(18, 18, 18, 0.2)';
    ctx.stroke();
    ctx.fillStyle = r.matched ? '#F6D766' : '#121212';
    ctx.textAlign = 'center';
    ctx.font = `900 18px ${FONT_STACK}`;
    ctx.fillText(r.matched ? '同频' : `R${r.roundIndex}`, axisX, nodeCy + 6);
    ctx.restore();

    cursorY += m.rowH + 22;
  });

  // 3. Clean Minimal Footer Capsule (No attribution!)
  const footY = totalHeight - 84;
  drawPill(ctx, width / 2 - 190, footY, 380, 48, '#121212');
  ctx.fillStyle = '#F6F2E9';
  ctx.textAlign = 'center';
  ctx.font = `700 20px ${FONT_STACK}`;
  const dateStr = formatDate(new Date());
  ctx.fillText(`${dateStr} · 终于想到一起`, width / 2, footY + 31);

  return canvas.toDataURL('image/png');
}

function drawWordCard(ctx, x, y, w, h, opts) {
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, 24);
  ctx.fillStyle = opts.matched ? '#FFFDF8' : '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Crisp signature color dot beside the word (matching top legend)
  const dotR = 7;
  const dotX = opts.align === 'left' ? x + 26 : x + w - 26;
  const dotY = y + 37;
  ctx.save();
  ctx.beginPath();
  ctx.arc(dotX, dotY, dotR, 0, Math.PI * 2);
  ctx.fillStyle = opts.accent;
  ctx.fill();
  ctx.restore();

  // Word text
  ctx.fillStyle = '#121212';
  ctx.font = `900 32px ${FONT_STACK}`;
  ctx.textAlign = opts.align;
  const textX = opts.align === 'left' ? x + 44 : x + w - 44;
  let ty = y + 48;
  for (const line of opts.wordLines) {
    ctx.fillText(line, textX, ty);
    ty += 40;
  }

  // Reason bubble if present
  if (opts.reasonLines.length > 0) {
    const bx = x + 18;
    const bw = w - 36;
    const bh = opts.reasonLines.length * 30 + 18;
    const by = ty - 14;
    drawRoundedRect(ctx, bx, by, bw, bh, 14);
    ctx.fillStyle = '#F6F2E9';
    ctx.fill();

    ctx.fillStyle = '#4E4A44';
    ctx.font = `500 22px ${FONT_STACK}`;
    let ry = by + 30;
    const rx = opts.align === 'left' ? bx + 12 : bx + bw - 12;
    for (const line of opts.reasonLines) {
      ctx.fillText(line, rx, ry);
      ry += 30;
    }
  }
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawPill(ctx, x, y, w, h, fill) {
  drawRoundedRect(ctx, x, y, w, h, h / 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function drawScallopBurst(ctx, cx, cy, outerR, petals, fill) {
  ctx.save();
  ctx.beginPath();
  const steps = petals * 16;
  for (let i = 0; i <= steps; i += 1) {
    const theta = (i / steps) * Math.PI * 2;
    const wave = Math.sin(theta * petals) * 10;
    const r = outerR + wave;
    const px = cx + Math.cos(theta) * r;
    const py = cy + Math.sin(theta) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

function wrapChineseText(ctx, text, maxWidth, font) {
  ctx.font = font;
  const chars = [...String(text || '')];
  const lines = [];
  let current = '';
  for (const ch of chars) {
    const test = current + ch;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = ch;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function truncateText(str, max) {
  const chars = [...String(str || '')];
  if (chars.length <= max) return str;
  return `${chars.slice(0, max - 1).join('')}…`;
}

function formatDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}.${m}.${day}`;
}
