/**
 * generatePlayerListPDF.js
 * Broadcast-themed 3x9 A4 Portrait Auction Player List PDF Generator
 * Uses 2x Retina HTML5 Canvas 2D rendering for pixel-exact badge centering,
 * zero text clipping, transparent PNG logos, and uncropped contain player photos.
 */
import { jsPDF } from 'jspdf';
import { THEMES } from './generateTeamPDF';

const FONT_FAMILY = 'Arial, Helvetica, sans-serif';
const PAGE_W = 1000;
const PAGE_H = 1414; // Strict A4 Portrait ratio (1 : 1.414)
const RENDER_SCALE = 2; // 2000 x 2828 crisp print resolution
const PAGE_W_MM = 210;
const PAGE_H_MM = 297;
const CARDS_PER_PAGE = 27; // 3 columns x 9 rows

const THEME_GRADIENT_STOPS = {
  black_gold: ['#181408', '#0C0B09', '#060606'],
  navy_gold: ['#0C2048', '#07142E', '#040916'],
  blue_brush: ['#DBE6FA', '#EDF3FC', '#E2ECF9'],
  dark_teal: ['#072228', '#030E12', '#010608'],
  midnight_yellow: ['#003657', '#002439', '#00121D'],
};

function roleColor(role, isLightTheme) {
  const r = (role || '').toUpperCase();
  if (isLightTheme) {
    if (r.includes('BAT')) return '#1D4ED8';
    if (r.includes('BOWL')) return '#B91C1C';
    if (r.includes('ALL')) return '#7E22CE';
    if (r.includes('WK') || r.includes('KEEP')) return '#047857';
    return '#334155';
  }
  if (r.includes('BAT')) return '#93C5FD';
  if (r.includes('BOWL')) return '#FCA5A5';
  if (r.includes('ALL')) return '#D8B4FE';
  if (r.includes('WK') || r.includes('KEEP')) return '#6EE7B7';
  return '#CBD5E1';
}

function getInitials(name) {
  return (name || 'P')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(w => w[0]?.toUpperCase() || '')
    .join('') || 'P';
}

function initialsColor(name) {
  const palette = ['#1E3A8A', '#065F46', '#581C87', '#7F1D1D', '#78350F', '#164E63'];
  let hash = 0;
  for (let i = 0; i < (name || '').length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return palette[Math.abs(hash) % palette.length];
}

async function toBase64(url) {
  try {
    const res = await fetch(url, { mode: 'cors', cache: 'force-cache' });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise(resolve => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

function loadImageElement(src) {
  if (!src) return Promise.resolve(null);
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function parseSerialValue(serial) {
  if (serial === undefined || serial === null) return { hasValue: false, num: Infinity, raw: '' };
  const raw = String(serial).trim();
  if (!raw) return { hasValue: false, num: Infinity, raw: '' };
  const parsed = Number(raw);
  return {
    hasValue: true,
    num: Number.isFinite(parsed) ? parsed : Infinity,
    raw,
  };
}

function sortPlayers(players, sortBy) {
  const copy = [...(players || [])];
  if (sortBy === 'alphabetical') {
    return copy.sort((a, b) => {
      const nameCmp = (a.name || '').trim().localeCompare((b.name || '').trim(), undefined, { sensitivity: 'base' });
      if (nameCmp !== 0) return nameCmp;
      const sa = parseSerialValue(a.serial_number);
      const sb = parseSerialValue(b.serial_number);
      return sa.num - sb.num;
    });
  }

  return copy.sort((a, b) => {
    const sa = parseSerialValue(a.serial_number);
    const sb = parseSerialValue(b.serial_number);
    if (sa.hasValue !== sb.hasValue) return sa.hasValue ? -1 : 1;
    if (sa.num !== sb.num) return sa.num - sb.num;
    if (sa.raw !== sb.raw) return sa.raw.localeCompare(sb.raw, undefined, { numeric: true, sensitivity: 'base' });
    return (a.name || '').trim().localeCompare((b.name || '').trim(), undefined, { sensitivity: 'base' });
  });
}

function traceRoundedRect(ctx, x, y, w, h, r) {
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

function drawContainImage(ctx, img, boxX, boxY, boxW, boxH) {
  if (!img || !img.naturalWidth || !img.naturalHeight) return;
  const scale = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  const dx = boxX + (boxW - dw) / 2;
  const dy = boxY + (boxH - dh) / 2;
  ctx.drawImage(img, dx, dy, dw, dh);
}

function wrapTextLines(ctx, text, maxWidth) {
  const words = (text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];

  const lines = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        // Split extra-long single token cleanly without overflow
        let part = '';
        for (const ch of word) {
          if (ctx.measureText(part + ch).width > maxWidth && part) {
            lines.push(part);
            part = ch;
          } else {
            part += ch;
          }
        }
        current = part;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawSpacedCenteredText(ctx, text, centerX, y, letterSpacing = 0) {
  if (!letterSpacing) {
    ctx.textAlign = 'center';
    ctx.fillText(text, centerX, y);
    return;
  }
  const chars = [...text];
  const widths = chars.map(c => ctx.measureText(c).width);
  const totalW = widths.reduce((a, b) => a + b, 0) + letterSpacing * Math.max(0, chars.length - 1);
  let cursor = centerX - totalW / 2;
  ctx.textAlign = 'left';
  chars.forEach((ch, idx) => {
    ctx.fillText(ch, cursor, y);
    cursor += widths[idx] + letterSpacing;
  });
}

function drawPlayerCard(ctx, player, imgElement, tk, x, y, w, h) {
  // Card container
  ctx.save();
  traceRoundedRect(ctx, x, y, w, h, 8);
  ctx.fillStyle = tk.cardBg;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = tk.cardBorder;
  ctx.stroke();

  // Left: Simple, uncropped, unfiltered player photo
  const photoPad = 7;
  const photoW = 96;
  const photoH = h - photoPad * 2;
  const photoX = x + photoPad;
  const photoY = y + photoPad;

  ctx.save();
  traceRoundedRect(ctx, photoX, photoY, photoW, photoH, 5);
  ctx.clip();

  if (imgElement) {
    ctx.fillStyle = tk.isLight ? '#E6EEFA' : 'rgba(0, 0, 0, 0.35)';
    ctx.fillRect(photoX, photoY, photoW, photoH);
    drawContainImage(ctx, imgElement, photoX, photoY, photoW, photoH);
  } else {
    ctx.fillStyle = initialsColor(player.name);
    ctx.fillRect(photoX, photoY, photoW, photoH);
    ctx.font = `900 28px ${FONT_FAMILY}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(getInitials(player.name), photoX + photoW / 2, photoY + photoH / 2 + 1);
  }
  ctx.restore();

  // Subtle photo frame border
  traceRoundedRect(ctx, photoX, photoY, photoW, photoH, 5);
  ctx.lineWidth = 1;
  ctx.strokeStyle = tk.cardBorder;
  ctx.stroke();

  // Right Info Block
  const infoX = photoX + photoW + 11;
  const infoMaxW = w - (infoX - x) - 9;

  // Measure Name (auto-scale cleanly from 12.5px down to 10px if very long)
  const pName = (player.name || 'PLAYER').trim().toUpperCase();
  let nameFontSize = 12;
  let nameLineH = 15.5;
  let nameLines = [];
  for (const size of [12, 11, 10]) {
    nameFontSize = size;
    nameLineH = size + 3.5;
    ctx.font = `bold ${size}px ${FONT_FAMILY}`;
    nameLines = wrapTextLines(ctx, pName, infoMaxW);
    if (nameLines.length <= 2) break;
  }
  if (nameLines.length > 2) {
    nameLines = [nameLines[0], `${nameLines[1]} ${nameLines.slice(2).join(' ')}`];
    // Trim 2nd line safely to fit infoMaxW
    while (ctx.measureText(nameLines[1] + '...').width > infoMaxW && nameLines[1].length > 3) {
      nameLines[1] = nameLines[1].slice(0, -1).trimEnd();
    }
    nameLines[1] = `${nameLines[1]}...`;
  }

  // Measure Role (scale down slightly if unusually wide)
  const roleStr = (player.role || 'PLAYER').trim().toUpperCase();
  let roleFontSize = 10;
  ctx.font = `bold ${roleFontSize}px ${FONT_FAMILY}`;
  if (ctx.measureText(roleStr).width > infoMaxW) {
    roleFontSize = 9;
    ctx.font = `bold ${roleFontSize}px ${FONT_FAMILY}`;
  }
  const roleLines = wrapTextLines(ctx, roleStr, infoMaxW).slice(0, 2);
  const roleLineH = roleFontSize + 3.5;

  const badgeH = 19;
  const ageH = 13.5;
  const gapBadgeName = 6;
  const gapNameAge = 4.5;
  const gapAgeRole = 3;

  const totalBlockH =
    badgeH +
    gapBadgeName +
    nameLines.length * nameLineH +
    gapNameAge +
    ageH +
    gapAgeRole +
    roleLines.length * roleLineH;

  let curY = y + Math.max(8, (h - totalBlockH) / 2);

  // 1. Assigned Serial Number Badge (mathematically centered with textBaseline = 'middle')
  const srInfo = parseSerialValue(player.serial_number);
  const badgeText = srInfo.hasValue ? `#${srInfo.raw}` : 'SR. —';
  ctx.font = `bold 10.5px ${FONT_FAMILY}`;
  const badgeTextW = ctx.measureText(badgeText).width;
  const badgeW = Math.max(34, Math.ceil(badgeTextW + 16));

  traceRoundedRect(ctx, infoX, curY, badgeW, badgeH, 4);
  ctx.fillStyle = srInfo.hasValue ? tk.accent : tk.accentDim;
  ctx.fill();

  ctx.fillStyle = srInfo.hasValue ? (tk.isLight ? '#FFFFFF' : '#0B0B14') : tk.textSecondary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(badgeText, infoX + badgeW / 2, curY + badgeH / 2 + 0.5);
  curY += badgeH + gapBadgeName;

  // 2. Player Name
  ctx.font = `bold ${nameFontSize}px ${FONT_FAMILY}`;
  ctx.fillStyle = tk.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  nameLines.forEach(line => {
    ctx.fillText(line, infoX, curY);
    curY += nameLineH;
  });
  curY += gapNameAge;

  // 3. Age
  const ageText = player.age !== undefined && player.age !== null && String(player.age).trim() !== ''
    ? `AGE: ${player.age} YR`
    : 'AGE: —';
  ctx.font = `bold 10px ${FONT_FAMILY}`;
  ctx.fillStyle = tk.textSecondary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(ageText, infoX, curY);
  curY += ageH + gapAgeRole;

  // 4. Role
  ctx.font = `bold ${roleFontSize}px ${FONT_FAMILY}`;
  ctx.fillStyle = roleColor(roleStr, tk.isLight);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  roleLines.forEach(line => {
    ctx.fillText(line, infoX, curY);
    curY += roleLineH;
  });

  ctx.restore();
}

function renderListPageCanvas({
  pagePlayers,
  tournamentName,
  leftLogoImg,
  rightLogoImg,
  pageNum,
  totalPages,
  imgMap,
  tk,
  themeKey,
}) {
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W * RENDER_SCALE;
  canvas.height = PAGE_H * RENDER_SCALE;
  const ctx = canvas.getContext('2d');
  ctx.scale(RENDER_SCALE, RENDER_SCALE);

  const isFirstPage = pageNum === 1;

  // Background gradient matching selected theme
  const stops = THEME_GRADIENT_STOPS[themeKey] || THEME_GRADIENT_STOPS.black_gold;
  ctx.fillStyle = tk.bg;
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);

  const bgGrad = ctx.createRadialGradient(PAGE_W / 2, 0, 20, PAGE_W / 2, PAGE_H * 0.45, PAGE_H * 0.9);
  bgGrad.addColorStop(0, stops[0]);
  bgGrad.addColorStop(0.55, stops[1]);
  bgGrad.addColorStop(1, stops[2]);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);

  // Subtle outer theme frame
  traceRoundedRect(ctx, 10, 10, PAGE_W - 20, PAGE_H - 20, 14);
  ctx.lineWidth = 1;
  ctx.strokeStyle = tk.headerBorder;
  ctx.stroke();

  // Header ONLY on first page (Logos + Tournament Name + "AUCTION PLAYER LIST")
  if (isFirstPage) {
    const logoSize = 90;
    const logoY = 24;
    if (leftLogoImg) drawContainImage(ctx, leftLogoImg, 26, logoY, logoSize, logoSize);
    if (rightLogoImg) drawContainImage(ctx, rightLogoImg, PAGE_W - 26 - logoSize, logoY, logoSize, logoSize);

    const cleanTournament = (tournamentName || '').trim().toUpperCase();
    const titleMaxW = PAGE_W - 260;

    if (cleanTournament) {
      let tFontSize = 25;
      ctx.font = `bold ${tFontSize}px ${FONT_FAMILY}`;
      let tLines = wrapTextLines(ctx, cleanTournament, titleMaxW);
      if (tLines.length > 1) {
        tFontSize = 21;
        ctx.font = `bold ${tFontSize}px ${FONT_FAMILY}`;
        tLines = wrapTextLines(ctx, cleanTournament, titleMaxW).slice(0, 2);
      }

      const tLineH = tFontSize + 5;
      const subH = 18;
      const blockH = tLines.length * tLineH + 6 + subH;
      let textY = 20 + (98 - blockH) / 2;

      ctx.fillStyle = tk.textPrimary;
      ctx.textBaseline = 'top';
      tLines.forEach(line => {
        drawSpacedCenteredText(ctx, line, PAGE_W / 2, textY, 1.2);
        textY += tLineH;
      });

      textY += 6;
      ctx.font = `bold 13px ${FONT_FAMILY}`;
      ctx.fillStyle = tk.accent;
      drawSpacedCenteredText(ctx, 'AUCTION PLAYER LIST', PAGE_W / 2, textY, 2.8);
    } else {
      ctx.font = `bold 20px ${FONT_FAMILY}`;
      ctx.fillStyle = tk.accent;
      ctx.textBaseline = 'middle';
      drawSpacedCenteredText(ctx, 'AUCTION PLAYER LIST', PAGE_W / 2, 69, 3.0);
    }
  }

  // 3 columns x 9 rows grid
  const padX = 26;
  const cols = 3;
  const gapX = 13;
  const cardW = (PAGE_W - padX * 2 - gapX * (cols - 1)) / cols;
  const gridStartY = isFirstPage ? 132 : 28;
  const cardH = isFirstPage ? 124 : 132;
  const gapY = isFirstPage ? 11 : 14;

  pagePlayers.forEach((player, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const cx = padX + col * (cardW + gapX);
    const cy = gridStartY + row * (cardH + gapY);
    const imgSrc = player.image || player.thumb_url;
    const imgEl = imgSrc ? imgMap.get(imgSrc) : null;
    drawPlayerCard(ctx, player, imgEl, tk, cx, cy, cardW, cardH);
  });

  // Minimal corner page number when multi-page
  if (totalPages > 1) {
    ctx.font = `bold 10px ${FONT_FAMILY}`;
    ctx.fillStyle = tk.accent;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(`PAGE ${pageNum} / ${totalPages}`, PAGE_W - 26, PAGE_H - 22);
  }

  return canvas;
}

export async function generatePlayerListPDF({
  tournamentName,
  leftLogoDataUrl,
  rightLogoDataUrl,
  sortBy = 'serial',
  themeKey,
  players,
  getImageUrl,
}) {
  const tk = THEMES[themeKey] || THEMES.black_gold;
  const sorted = sortPlayers(players, sortBy);
  if (sorted.length === 0) {
    alert('No players found to export.');
    return;
  }

  // Pre-load optional transparent/regular header logos
  const [leftLogoImg, rightLogoImg] = await Promise.all([
    loadImageElement(leftLogoDataUrl),
    loadImageElement(rightLogoDataUrl),
  ]);

  // Deduplicate and pre-fetch player images into HTMLImageElements in batches
  const uniqueUrls = Array.from(new Set(
    sorted.map(p => p.image || p.thumb_url).filter(Boolean)
  ));
  const imgMap = new Map();
  const BATCH_SIZE = 24;
  for (let i = 0; i < uniqueUrls.length; i += BATCH_SIZE) {
    const batch = uniqueUrls.slice(i, i + BATCH_SIZE);
    await Promise.all(batch.map(async src => {
      const dataUrl = await toBase64(getImageUrl(src));
      if (dataUrl) {
        const imgEl = await loadImageElement(dataUrl);
        if (imgEl) imgMap.set(src, imgEl);
      }
    }));
  }

  // Chunk into pages of 27 players (3 columns x 9 rows)
  const pages = [];
  for (let i = 0; i < sorted.length; i += CARDS_PER_PAGE) {
    pages.push(sorted.slice(i, i + CARDS_PER_PAGE));
  }

  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });

  for (let i = 0; i < pages.length; i++) {
    if (i > 0) doc.addPage();

    const canvas = renderListPageCanvas({
      pagePlayers: pages[i],
      tournamentName,
      leftLogoImg,
      rightLogoImg,
      pageNum: i + 1,
      totalPages: pages.length,
      imgMap,
      tk,
      themeKey,
    });

    const imgData = canvas.toDataURL('image/jpeg', 0.94);
    doc.addImage(imgData, 'JPEG', 0, 0, PAGE_W_MM, PAGE_H_MM, undefined, 'FAST');
  }

  const baseName = (tournamentName || 'Auction').trim().replace(/[^a-z0-9]/gi, '_');
  const suffix = sortBy === 'alphabetical' ? 'Alphabetical' : 'Serial_Wise';
  doc.save(`${baseName}_Player_List_${suffix}.pdf`);
}
