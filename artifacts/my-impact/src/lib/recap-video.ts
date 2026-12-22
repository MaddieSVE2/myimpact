import { formatCurrency, formatNumber } from "@/lib/utils";

export type RecapVideoFormat = "portrait" | "landscape";

export const VIDEO_DIMENSIONS: Record<RecapVideoFormat, { width: number; height: number }> = {
  portrait: { width: 1080, height: 1920 },
  landscape: { width: 1920, height: 1080 },
};

export const VIDEO_WIDTH = VIDEO_DIMENSIONS.portrait.width;
export const VIDEO_HEIGHT = VIDEO_DIMENSIONS.portrait.height;
export const SCENE_DURATION = 2.4;
export const CROSSFADE = 0.4;
export const FPS = 30;

const COLOR_BG = "#1a2e3a";
const COLOR_ORANGE = "#e8622a";
const COLOR_WHITE = "#ffffff";
const FONT_DISPLAY = "'Outfit', 'Inter', sans-serif";
const FONT_SERIF = "'Fraunces', 'Outfit', serif";

export interface RecapVideoData {
  year: number;
  displayName: string | null;
  showMoney: boolean;
  totalValue: number;
  totalHours: number;
  recordCount: number;
  topSdg: { name: string; color: string } | null;
  topActivity: { name: string; hours: number; value: number; category: string; metricLabel?: string } | null;
  skills?: string[];
  biggestRecord: {
    title: string;
    dateLabel: string;
    totalValue: number;
    totalHours: number;
  } | null;
  appUrl: string;
  logoImage: HTMLImageElement | null;
}

export interface RecapVideoOptions {
  format?: RecapVideoFormat;
  musicUrl?: string | null;
  onProgress?: (progress: number) => void;
}

export interface RecapPosterOptions {
  format?: RecapVideoFormat;
}

export interface RecapVideoResult {
  blob: Blob;
  mimeType: string;
  extension: "mp4" | "webm";
  format: RecapVideoFormat;
  hasAudio: boolean;
}

interface VideoLayout {
  format: RecapVideoFormat;
  width: number;
  height: number;
  cx: number;
  isLandscape: boolean;
  eyebrowSize: number;
  eyebrowSpacing: number;
  captionSize: number;
  captionLineHeight: number;
  captionMaxWidth: number;
  contentMaxWidth: number;
}

function getLayout(format: RecapVideoFormat): VideoLayout {
  const { width, height } = VIDEO_DIMENSIONS[format];
  const isLandscape = format === "landscape";
  return {
    format,
    width,
    height,
    cx: width / 2,
    isLandscape,
    eyebrowSize: isLandscape ? 32 : 38,
    eyebrowSpacing: isLandscape ? 5 : 6,
    captionSize: isLandscape ? 38 : 44,
    captionLineHeight: isLandscape ? 52 : 60,
    captionMaxWidth: isLandscape ? 1320 : 860,
    contentMaxWidth: isLandscape ? 1520 : 940,
  };
}

export function isVideoExportSupported(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof MediaRecorder === "undefined") return false;
  if (typeof HTMLCanvasElement === "undefined") return false;
  if (typeof HTMLCanvasElement.prototype.captureStream !== "function") return false;
  return pickMimeType(false) !== null;
}

function pickMimeType(withAudio: boolean): { mimeType: string; extension: "mp4" | "webm" } | null {
  const candidates: Array<{ mimeType: string; extension: "mp4" | "webm" }> = withAudio
    ? [
        { mimeType: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", extension: "mp4" },
        { mimeType: "video/mp4;codecs=avc1,mp4a.40.2", extension: "mp4" },
        { mimeType: "video/mp4", extension: "mp4" },
        { mimeType: "video/webm;codecs=vp9,opus", extension: "webm" },
        { mimeType: "video/webm;codecs=vp8,opus", extension: "webm" },
        { mimeType: "video/webm", extension: "webm" },
      ]
    : [
        { mimeType: "video/mp4;codecs=avc1", extension: "mp4" },
        { mimeType: "video/mp4", extension: "mp4" },
        { mimeType: "video/webm;codecs=vp9", extension: "webm" },
        { mimeType: "video/webm;codecs=vp8", extension: "webm" },
        { mimeType: "video/webm", extension: "webm" },
      ];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
    } catch {
      // ignore
    }
  }
  return null;
}

function buildScenes(data: RecapVideoData, layout: VideoLayout): Scene[] {
  const scenes: Scene[] = [];
  scenes.push(introScene(data, layout));
  scenes.push(headlineScene(data, layout));
  if (data.topSdg) scenes.push(sdgScene(data, data.topSdg, layout));
  if (data.topActivity) scenes.push(activityScene(data, data.topActivity, layout));
  if (data.skills && data.skills.length > 0) scenes.push(skillsScene(data, data.skills.slice(0, 6), layout));
  if (data.biggestRecord) scenes.push(biggestScene(data, data.biggestRecord, layout));
  scenes.push(outroScene(data, layout));
  return scenes;
}

interface Scene {
  paint(ctx: CanvasRenderingContext2D, alpha: number, localT: number): void;
}

function easeOut(t: number) {
  return 1 - Math.pow(1 - t, 3);
}

function withFade(
  ctx: CanvasRenderingContext2D,
  alpha: number,
  localT: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
) {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  const slide = (1 - easeOut(Math.min(1, localT / 0.6))) * 36;
  ctx.translate(0, slide);
  draw(ctx);
  ctx.restore();
}

function drawBackground(ctx: CanvasRenderingContext2D, layout: VideoLayout, t: number) {
  const { width, height, isLandscape } = layout;
  ctx.fillStyle = COLOR_BG;
  ctx.fillRect(0, 0, width, height);

  // Top-right orange blob, slowly drifting
  const cx1 = (isLandscape ? width * 0.85 : 880) + Math.sin(t * 0.35) * 60;
  const cy1 = (isLandscape ? height * 0.16 : 240) + Math.cos(t * 0.4) * 40;
  const r1 = isLandscape ? 780 : 760;
  const grad1 = ctx.createRadialGradient(cx1, cy1, 0, cx1, cy1, r1);
  grad1.addColorStop(0, "rgba(232,98,42,0.55)");
  grad1.addColorStop(1, "rgba(232,98,42,0)");
  ctx.fillStyle = grad1;
  ctx.fillRect(0, 0, width, height);

  // Bottom-left teal blob
  const cx2 = (isLandscape ? width * 0.14 : 180) + Math.cos(t * 0.3) * 60;
  const cy2 = (isLandscape ? height * 0.86 : 1700) + Math.sin(t * 0.45) * 40;
  const r2 = isLandscape ? 680 : 640;
  const grad2 = ctx.createRadialGradient(cx2, cy2, 0, cx2, cy2, r2);
  grad2.addColorStop(0, "rgba(86,160,180,0.45)");
  grad2.addColorStop(1, "rgba(86,160,180,0)");
  ctx.fillStyle = grad2;
  ctx.fillRect(0, 0, width, height);
}

function setFont(
  ctx: CanvasRenderingContext2D,
  size: number,
  weight: number | string = 700,
  family: string = FONT_DISPLAY,
  italic: boolean = false,
) {
  const style = italic ? "italic " : "";
  ctx.font = `${style}${weight} ${size}px ${family}`;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? line + " " + word : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function fitFontSize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  startSize: number,
  minSize: number,
  weight: number | string,
  family: string,
): number {
  let size = startSize;
  while (size > minSize) {
    setFont(ctx, size, weight, family);
    if (ctx.measureText(text).width <= maxWidth) return size;
    size -= 4;
  }
  return minSize;
}

function drawCenteredLines(
  ctx: CanvasRenderingContext2D,
  lines: string[],
  centerX: number,
  centerY: number,
  lineHeight: number,
  color: string,
) {
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const totalH = lines.length * lineHeight;
  const startY = centerY - totalH / 2 + lineHeight / 2;
  lines.forEach((line, i) => {
    ctx.fillText(line, centerX, startY + i * lineHeight);
  });
}

function drawEyebrow(
  ctx: CanvasRenderingContext2D,
  text: string,
  layout: VideoLayout,
  y: number,
  color: string = "rgba(255,255,255,0.55)",
) {
  setFont(ctx, layout.eyebrowSize, 800);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = color;
  const spacing = layout.eyebrowSpacing;
  const upper = text.toUpperCase();
  let totalWidth = 0;
  const widths: number[] = [];
  for (const ch of upper) {
    const w = ctx.measureText(ch).width;
    widths.push(w);
    totalWidth += w;
  }
  totalWidth += spacing * (upper.length - 1);
  let x = layout.cx - totalWidth / 2;
  for (let i = 0; i < upper.length; i++) {
    ctx.fillText(upper[i], x + widths[i] / 2, y);
    x += widths[i] + spacing;
  }
}

function drawCaption(
  ctx: CanvasRenderingContext2D,
  text: string,
  layout: VideoLayout,
  topY: number,
) {
  setFont(ctx, layout.captionSize, 500);
  ctx.fillStyle = "rgba(255,255,255,0.78)";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const lines = wrapLines(ctx, text, layout.captionMaxWidth);
  lines.forEach((line, i) => {
    ctx.fillText(line, layout.cx, topY + i * layout.captionLineHeight);
  });
  return topY + lines.length * layout.captionLineHeight;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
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

function truncateToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1).trimEnd();
  }
  return `${trimmed}…`;
}

function introScene(data: RecapVideoData, layout: VideoLayout): Scene {
  const firstName = data.displayName?.trim().split(/\s+/)[0] ?? null;
  const possessive = firstName
    ? `${firstName}${firstName.endsWith("s") ? "'" : "'s"} year in`
    : "My year in";
  const { cx, isLandscape } = layout;

  interface CoverStat {
    value: string;
    label: string;
    accentColor?: string;
    dotColor?: string;
  }

  const stats: CoverStat[] = data.showMoney
    ? [
        { value: formatCurrency(data.totalValue), label: "SOCIAL VALUE", accentColor: COLOR_ORANGE },
        { value: `${formatNumber(data.totalHours)} hrs`, label: "TIME GIVEN" },
        { value: formatNumber(data.recordCount), label: data.recordCount === 1 ? "RECORD" : "RECORDS" },
      ]
    : [
        { value: `${formatNumber(data.totalHours)} hrs`, label: "TIME GIVEN", accentColor: COLOR_ORANGE },
        { value: formatNumber(data.recordCount), label: data.recordCount === 1 ? "RECORD" : "RECORDS" },
        ...(data.topSdg
          ? [{ value: data.topSdg.name, label: "TOP UN GOAL", dotColor: data.topSdg.color }]
          : []),
      ];

  return {
    paint(ctx, alpha, localT) {
      withFade(ctx, alpha, localT, (ctx) => {
        // Brand mark at top
        const logoY = isLandscape ? 120 : 250;
        if (data.logoImage && data.logoImage.complete && data.logoImage.naturalWidth > 0) {
          const maxW = isLandscape ? 210 : 260;
          const maxH = isLandscape ? 64 : 80;
          const ratio = data.logoImage.naturalHeight / data.logoImage.naturalWidth;
          let targetW = maxW;
          let targetH = targetW * ratio;
          if (targetH > maxH) {
            targetH = maxH;
            targetW = targetH / ratio;
          }
          ctx.save();
          ctx.globalAlpha *= 0.92;
          ctx.drawImage(data.logoImage, cx - targetW / 2, logoY - targetH / 2, targetW, targetH);
          ctx.restore();
        } else {
          setFont(ctx, isLandscape ? 36 : 44, 800, FONT_DISPLAY);
          ctx.fillStyle = "rgba(255,255,255,0.88)";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("My Impact", cx, logoY);
        }

        // Year eyebrow
        drawEyebrow(
          ctx,
          `${data.year} · Year in social impact`,
          layout,
          isLandscape ? 235 : 420,
          COLOR_ORANGE,
        );

        // Two-line editorial cover title
        const titleSize = isLandscape ? 112 : 122;
        const fittedHeadingSize = fitFontSize(
          ctx,
          possessive,
          layout.contentMaxWidth,
          titleSize,
          70,
          900,
          FONT_SERIF,
        );
        setFont(ctx, fittedHeadingSize, 900, FONT_SERIF);
        ctx.fillStyle = COLOR_WHITE;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(possessive, cx, isLandscape ? 360 : 590);

        setFont(ctx, titleSize, 900, FONT_SERIF, true);
        ctx.fillStyle = COLOR_ORANGE;
        ctx.fillText("social impact.", cx, isLandscape ? 488 : 745);

        // Headline stats strip so the cover screen is immediately meaningful
        const cardW = isLandscape ? 1360 : 920;
        const cardH = isLandscape ? 196 : 230;
        const cardX = cx - cardW / 2;
        const cardY = isLandscape ? 615 : 945;

        ctx.save();
        drawRoundedRect(ctx, cardX, cardY, cardW, cardH, isLandscape ? 24 : 28);
        ctx.fillStyle = "rgba(255,255,255,0.08)";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "rgba(255,255,255,0.16)";
        ctx.stroke();

        const colW = cardW / stats.length;
        stats.forEach((stat, idx) => {
          const colCx = cardX + colW * idx + colW / 2;
          if (idx > 0) {
            const divX = cardX + colW * idx;
            ctx.beginPath();
            ctx.moveTo(divX, cardY + 34);
            ctx.lineTo(divX, cardY + cardH - 34);
            ctx.strokeStyle = "rgba(255,255,255,0.14)";
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }

          const innerMaxW = colW - (isLandscape ? 56 : 36);
          const valueStartSize = stat.dotColor
            ? (isLandscape ? 38 : 34)
            : (isLandscape ? 58 : 54);
          const valueMinSize = stat.dotColor ? 24 : 32;
          const valueSize = fitFontSize(
            ctx,
            stat.value,
            innerMaxW - (stat.dotColor ? 28 : 0),
            valueStartSize,
            valueMinSize,
            900,
            FONT_DISPLAY,
          );
          setFont(ctx, valueSize, 900, FONT_DISPLAY);
          const displayVal = truncateToWidth(ctx, stat.value, innerMaxW - (stat.dotColor ? 28 : 0));
          const valY = cardY + cardH * 0.42;

          ctx.textBaseline = "middle";
          if (stat.dotColor) {
            const textW = ctx.measureText(displayVal).width;
            const dotR = isLandscape ? 9 : 8;
            const gap = 12;
            const totalW = dotR * 2 + gap + textW;
            const startX = colCx - totalW / 2;
            ctx.beginPath();
            ctx.arc(startX + dotR, valY, dotR, 0, Math.PI * 2);
            ctx.fillStyle = stat.dotColor;
            ctx.fill();
            ctx.fillStyle = COLOR_WHITE;
            ctx.textAlign = "left";
            ctx.fillText(displayVal, startX + dotR * 2 + gap, valY);
          } else {
            ctx.fillStyle = stat.accentColor ?? COLOR_WHITE;
            ctx.textAlign = "center";
            ctx.fillText(displayVal, colCx, valY);
          }

          setFont(ctx, isLandscape ? 21 : 22, 700, FONT_DISPLAY);
          ctx.fillStyle = "rgba(255,255,255,0.62)";
          ctx.textAlign = "center";
          ctx.fillText(stat.label, colCx, cardY + cardH * 0.74);
        });
        ctx.restore();

        // Subtle footer URL
        setFont(ctx, isLandscape ? 28 : 34, 700, FONT_DISPLAY);
        ctx.fillStyle = "rgba(255,255,255,0.5)";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(data.appUrl, cx, isLandscape ? 945 : 1660);
      });
    },
  };
}

function headlineScene(data: RecapVideoData, layout: VideoLayout): Scene {
  const { cx, isLandscape, contentMaxWidth } = layout;
  return {
    paint(ctx, alpha, localT) {
      withFade(ctx, alpha, localT, (ctx) => {
        if (data.showMoney) {
          drawEyebrow(ctx, "Total social value", layout, isLandscape ? 280 : 760);

          const text = formatCurrency(data.totalValue);
          const size = fitFontSize(
            ctx,
            text,
            contentMaxWidth,
            isLandscape ? 240 : 280,
            120,
            900,
            FONT_DISPLAY,
          );
          setFont(ctx, size, 900, FONT_DISPLAY);
          ctx.fillStyle = COLOR_ORANGE;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(text, cx, isLandscape ? 510 : 990);

          drawCaption(
            ctx,
            `Across ${formatNumber(data.totalHours)} hours of work that mattered in ${data.year}.`,
            layout,
            isLandscape ? 710 : 1200,
          );
        } else {
          drawEyebrow(ctx, "Hours given", layout, isLandscape ? 280 : 760);

          const num = formatNumber(data.totalHours);
          const numSize = isLandscape ? 240 : 280;
          const unitSize = isLandscape ? 104 : 120;
          const figY = isLandscape ? 510 : 990;

          setFont(ctx, numSize, 900, FONT_DISPLAY);
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const numWidth = ctx.measureText(num).width;
          setFont(ctx, unitSize, 700, FONT_DISPLAY);
          const hrsWidth = ctx.measureText(" hrs").width;
          const total = numWidth + hrsWidth;
          let cursor = cx - total / 2;
          setFont(ctx, numSize, 900, FONT_DISPLAY);
          ctx.fillStyle = COLOR_WHITE;
          ctx.textAlign = "left";
          ctx.fillText(num, cursor, figY);
          cursor += numWidth;
          setFont(ctx, unitSize, 700, FONT_DISPLAY);
          ctx.fillStyle = "rgba(255,255,255,0.55)";
          ctx.fillText(" hrs", cursor, figY);
          ctx.textAlign = "center";

          drawCaption(
            ctx,
            data.totalHours >= 100
              ? "An extraordinary amount of time given to others."
              : "Every hour adds up. Yours did this year.",
            layout,
            isLandscape ? 710 : 1200,
          );
        }
      });
    },
  };
}

function sdgScene(
  data: RecapVideoData,
  sdg: { name: string; color: string },
  layout: VideoLayout,
): Scene {
  const { cx, isLandscape, contentMaxWidth } = layout;
  return {
    paint(ctx, alpha, localT) {
      withFade(ctx, alpha, localT, (ctx) => {
        drawEyebrow(ctx, "Your top UN goal", layout, isLandscape ? 260 : 720);

        let size = isLandscape ? 116 : 130;
        const maxLines = isLandscape ? 2 : 3;
        let lines: string[] = [];
        while (size > 56) {
          setFont(ctx, size, 900, FONT_DISPLAY);
          lines = wrapLines(ctx, sdg.name, contentMaxWidth);
          if (lines.length <= maxLines) break;
          size -= 6;
        }
        setFont(ctx, size, 900, FONT_DISPLAY);
        const lineHeight = size * 1.08;
        drawCenteredLines(ctx, lines, cx, isLandscape ? 500 : 1000, lineHeight, sdg.color);

        drawCaption(
          ctx,
          data.showMoney && data.topSdg
            ? "The goal you contributed to most this year."
            : "This was the goal you contributed to most.",
          layout,
          isLandscape ? 720 : 1280,
        );
      });
    },
  };
}

function activityScene(
  data: RecapVideoData,
  a: { name: string; hours: number; value: number; category: string; metricLabel?: string },
  layout: VideoLayout,
): Scene {
  const { cx, isLandscape, contentMaxWidth } = layout;
  const metric = a.metricLabel ?? `${formatNumber(a.hours)} ${a.hours === 1 ? "hour" : "hours"}`;
  return {
    paint(ctx, alpha, localT) {
      withFade(ctx, alpha, localT, (ctx) => {
        drawEyebrow(ctx, "Your standout activity", layout, isLandscape ? 260 : 720);

        let size = isLandscape ? 110 : 120;
        const maxLines = isLandscape ? 2 : 3;
        let lines: string[] = [];
        while (size > 54) {
          setFont(ctx, size, 900, FONT_DISPLAY);
          lines = wrapLines(ctx, a.name, contentMaxWidth);
          if (lines.length <= maxLines) break;
          size -= 6;
        }
        setFont(ctx, size, 900, FONT_DISPLAY);
        drawCenteredLines(ctx, lines, cx, isLandscape ? 495 : 1000, size * 1.1, COLOR_WHITE);

        const caption = data.showMoney
          ? `${formatCurrency(a.value)} of value · ${metric}`
          : `${metric} in ${a.category.toLowerCase()}`;
        const capSize = isLandscape ? 44 : 50;
        setFont(ctx, capSize, 700);
        const capLines = wrapLines(ctx, caption, contentMaxWidth);
        drawCenteredLines(ctx, capLines, cx, isLandscape ? 730 : 1320, capSize * 1.25, COLOR_ORANGE);
      });
    },
  };
}

function skillsScene(
  data: RecapVideoData,
  skills: string[],
  layout: VideoLayout,
): Scene {
  const { cx, isLandscape, contentMaxWidth } = layout;
  return {
    paint(ctx, alpha, localT) {
      withFade(ctx, alpha, localT, (ctx) => {
        drawEyebrow(ctx, "Skills I've developed", layout, isLandscape ? 215 : 640);

        const pillFontSize = isLandscape ? 38 : 42;
        const padX = isLandscape ? 36 : 38;
        const pillH = isLandscape ? 80 : 88;
        const gapX = isLandscape ? 22 : 20;
        const gapY = isLandscape ? 24 : 26;

        setFont(ctx, pillFontSize, 700, FONT_DISPLAY);
        const pills = skills.map((label, idx) => ({
          label,
          w: Math.min(contentMaxWidth, Math.ceil(ctx.measureText(label).width) + padX * 2),
          highlight: idx < 2,
        }));

        // Pack pills into balanced rows within contentMaxWidth
        const rows: Array<typeof pills> = [];
        let current: typeof pills = [];
        let rowW = 0;
        for (const p of pills) {
          const nextW = current.length === 0 ? p.w : rowW + gapX + p.w;
          if (current.length > 0 && nextW > contentMaxWidth) {
            rows.push(current);
            current = [p];
            rowW = p.w;
          } else {
            current.push(p);
            rowW = nextW;
          }
        }
        if (current.length > 0) rows.push(current);

        const totalH = rows.length * pillH + (rows.length - 1) * gapY;
        const centerY = isLandscape ? 545 : 1030;
        let y = centerY - totalH / 2;

        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (const row of rows) {
          const w = row.reduce((acc, p) => acc + p.w, 0) + (row.length - 1) * gapX;
          let x = cx - w / 2;
          for (const p of row) {
            ctx.save();
            ctx.fillStyle = p.highlight ? "rgba(232,98,42,0.22)" : "rgba(255,255,255,0.08)";
            ctx.strokeStyle = p.highlight ? "rgba(232,98,42,0.75)" : "rgba(255,255,255,0.22)";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.roundRect(x, y, p.w, pillH, pillH / 2);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = COLOR_WHITE;
            setFont(ctx, pillFontSize, 700, FONT_DISPLAY);
            ctx.fillText(p.label, x + p.w / 2, y + pillH / 2 + 1);
            ctx.restore();
            x += p.w + gapX;
          }
          y += pillH + gapY;
        }

        const sub = data.totalHours > 0
          ? `Built across ${formatNumber(data.totalHours)} hours in ${data.year}`
          : `Built through your ${data.year} volunteering`;
        setFont(ctx, isLandscape ? 34 : 38, 600);
        drawCenteredLines(ctx, [sub], cx, isLandscape ? 830 : 1400, 44, "rgba(255,255,255,0.68)");
      });
    },
  };
}

function biggestScene(
  data: RecapVideoData,
  b: { title: string; dateLabel: string; totalValue: number; totalHours: number },
  layout: VideoLayout,
): Scene {
  const { cx, isLandscape, contentMaxWidth } = layout;
  return {
    paint(ctx, alpha, localT) {
      withFade(ctx, alpha, localT, (ctx) => {
        drawEyebrow(ctx, "Biggest single record", layout, isLandscape ? 225 : 700);

        let size = isLandscape ? 78 : 90;
        const maxLines = isLandscape ? 2 : 3;
        let lines: string[] = [];
        while (size > 44) {
          setFont(ctx, size, 800, FONT_DISPLAY);
          lines = wrapLines(ctx, b.title, contentMaxWidth);
          if (lines.length <= maxLines) break;
          size -= 4;
        }
        setFont(ctx, size, 800, FONT_DISPLAY);
        drawCenteredLines(ctx, lines, cx, isLandscape ? 380 : 880, size * 1.15, COLOR_WHITE);

        setFont(ctx, isLandscape ? 32 : 36, 600);
        ctx.fillStyle = "rgba(255,255,255,0.55)";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(b.dateLabel, cx, isLandscape ? 520 : 1080);

        const valueY = isLandscape ? 700 : 1280;
        if (data.showMoney) {
          const text = formatCurrency(b.totalValue);
          const fs = fitFontSize(
            ctx,
            text,
            contentMaxWidth,
            isLandscape ? 196 : 220,
            110,
            900,
            FONT_DISPLAY,
          );
          setFont(ctx, fs, 900, FONT_DISPLAY);
          ctx.fillStyle = COLOR_ORANGE;
          ctx.fillText(text, cx, valueY);
        } else {
          const num = formatNumber(b.totalHours);
          const numSize = isLandscape ? 196 : 220;
          const unitSize = isLandscape ? 88 : 100;
          setFont(ctx, numSize, 900, FONT_DISPLAY);
          const numWidth = ctx.measureText(num).width;
          setFont(ctx, unitSize, 700, FONT_DISPLAY);
          const hrsWidth = ctx.measureText(" hrs").width;
          const total = numWidth + hrsWidth;
          let cursor = cx - total / 2;
          setFont(ctx, numSize, 900, FONT_DISPLAY);
          ctx.fillStyle = COLOR_WHITE;
          ctx.textAlign = "left";
          ctx.fillText(num, cursor, valueY);
          cursor += numWidth;
          setFont(ctx, unitSize, 700, FONT_DISPLAY);
          ctx.fillStyle = "rgba(255,255,255,0.55)";
          ctx.fillText(" hrs", cursor, valueY);
        }
      });
    },
  };
}

function outroScene(data: RecapVideoData, layout: VideoLayout): Scene {
  const { cx, isLandscape } = layout;
  return {
    paint(ctx, alpha, localT) {
      withFade(ctx, alpha, localT, (ctx) => {
        drawEyebrow(ctx, "Powered by", layout, isLandscape ? 260 : 820);

        const logoY = isLandscape ? 445 : 960;
        if (data.logoImage && data.logoImage.complete && data.logoImage.naturalWidth > 0) {
          const targetW = isLandscape ? 460 : 520;
          const ratio = data.logoImage.naturalHeight / data.logoImage.naturalWidth;
          const targetH = targetW * ratio;
          ctx.drawImage(
            data.logoImage,
            cx - targetW / 2,
            logoY - targetH / 2,
            targetW,
            targetH,
          );
        } else {
          setFont(ctx, isLandscape ? 116 : 130, 900, FONT_DISPLAY);
          ctx.fillStyle = COLOR_WHITE;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("My Impact", cx, logoY);
        }

        setFont(ctx, isLandscape ? 48 : 56, 800, FONT_DISPLAY);
        ctx.fillStyle = COLOR_ORANGE;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(data.appUrl, cx, isLandscape ? 635 : 1180);

        drawCaption(
          ctx,
          "Track your impact in hours and pounds. Share your year.",
          layout,
          isLandscape ? 730 : 1300,
        );
      });
    },
  };
}

interface SceneTimeline {
  scenes: Scene[];
  starts: number[];
  totalDuration: number;
}

function buildTimeline(scenes: Scene[]): SceneTimeline {
  const step = SCENE_DURATION - CROSSFADE;
  const starts = scenes.map((_, i) => i * step);
  const totalDuration = (scenes.length - 1) * step + SCENE_DURATION;
  return { scenes, starts, totalDuration };
}

function paintFrame(
  ctx: CanvasRenderingContext2D,
  layout: VideoLayout,
  timeline: SceneTimeline,
  t: number,
) {
  drawBackground(ctx, layout, t);
  for (let i = 0; i < timeline.scenes.length; i++) {
    const start = timeline.starts[i];
    const end = start + SCENE_DURATION;
    if (t < start || t > end) continue;
    const localT = t - start;
    let alpha = 1;
    if (i > 0 && localT < CROSSFADE) {
      alpha = localT / CROSSFADE;
    } else if (end - t < CROSSFADE && i < timeline.scenes.length - 1) {
      alpha = (end - t) / CROSSFADE;
    }
    // Keep the opening title card settled at full opacity from frame 0 so
    // platforms like LinkedIn that use the first frame as a thumbnail show
    // the title instead of a blank background.
    const paintLocalT = i === 0 ? Math.max(localT, 0.6) : localT;
    timeline.scenes[i].paint(ctx, alpha, paintLocalT);
  }
}

async function ensureFontsReady() {
  if (typeof document === "undefined") return;
  const fonts = document.fonts;
  if (!fonts) return;
  try {
    await Promise.all([
      fonts.load("900 200px Outfit"),
      fonts.load("900 140px Fraunces"),
      fonts.load("700 60px Outfit"),
      fonts.load("800 38px Outfit"),
    ]);
    await fonts.ready;
  } catch {
    // ignore
  }
}

interface PreparedAudio {
  track: MediaStreamTrack;
  start: () => void;
  cleanup: () => void;
}

async function prepareAudioTrack(
  musicUrl: string,
  totalDuration: number,
): Promise<PreparedAudio | null> {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  let audioCtx: AudioContext | null = null;
  try {
    const res = await fetch(musicUrl);
    if (!res.ok) return null;
    const arrayBuffer = await res.arrayBuffer();

    audioCtx = new AudioCtx();
    if (audioCtx.state === "suspended") {
      try {
        await audioCtx.resume();
      } catch {
        // Autoplay policy may block resume without user gesture
      }
    }
    if (audioCtx.state !== "running") {
      await audioCtx.close().catch(() => {});
      return null;
    }

    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    const destination = audioCtx.createMediaStreamDestination();
    const gainNode = audioCtx.createGain();
    const source = audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.loop = true;

    source.connect(gainNode);
    gainNode.connect(destination);

    const track = destination.stream.getAudioTracks()[0];
    if (!track) {
      await audioCtx.close().catch(() => {});
      return null;
    }

    let started = false;
    const ctxRef = audioCtx;
    return {
      track,
      start: () => {
        if (started) return;
        started = true;
        const now = ctxRef.currentTime;
        const fadeInEnd = now + 0.6;
        const fadeOutStart = now + Math.max(0.8, totalDuration - 1.2);
        const fadeOutEnd = now + totalDuration + 0.2;
        gainNode.gain.setValueAtTime(0.001, now);
        gainNode.gain.linearRampToValueAtTime(0.85, fadeInEnd);
        gainNode.gain.setValueAtTime(0.85, fadeOutStart);
        gainNode.gain.linearRampToValueAtTime(0.001, fadeOutEnd);
        source.start(now);
      },
      cleanup: () => {
        try {
          if (started) source.stop();
        } catch {
          // ignore
        }
        try {
          source.disconnect();
          gainNode.disconnect();
        } catch {
          // ignore
        }
        try {
          track.stop();
        } catch {
          // ignore
        }
        ctxRef.close().catch(() => {});
      },
    };
  } catch (err) {
    console.warn("Could not attach background music to recap video", err);
    if (audioCtx) {
      audioCtx.close().catch(() => {});
    }
    return null;
  }
}

export async function buildRecapPoster(
  data: RecapVideoData,
  options: RecapPosterOptions = {},
): Promise<Blob> {
  const format: RecapVideoFormat = options.format ?? "portrait";
  const layout = getLayout(format);
  await ensureFontsReady();

  const canvas = document.createElement("canvas");
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not get 2D canvas context");

  drawBackground(ctx, layout, 0);
  introScene(data, layout).paint(ctx, 1, 1);

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Failed to generate poster image"));
      },
      "image/jpeg",
      0.92,
    );
  });
}

export async function buildRecapVideo(
  data: RecapVideoData,
  options: RecapVideoOptions = {},
): Promise<RecapVideoResult> {
  const format: RecapVideoFormat = options.format ?? "portrait";
  const layout = getLayout(format);

  await ensureFontsReady();

  const scenes = buildScenes(data, layout);
  const timeline = buildTimeline(scenes);

  const preparedAudio = options.musicUrl
    ? await prepareAudioTrack(options.musicUrl, timeline.totalDuration)
    : null;
  const hasAudio = preparedAudio !== null;

  const mime = pickMimeType(hasAudio) ?? pickMimeType(false);
  if (!mime) {
    preparedAudio?.cleanup();
    throw new Error("MediaRecorder not supported in this browser");
  }

  const canvas = document.createElement("canvas");
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    preparedAudio?.cleanup();
    throw new Error("Could not get 2D canvas context");
  }

  const canvasStream = canvas.captureStream(FPS);
  const stream = hasAudio
    ? new MediaStream([...canvasStream.getVideoTracks(), preparedAudio.track])
    : canvasStream;

  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, {
      mimeType: mime.mimeType,
      videoBitsPerSecond: 6_000_000,
      ...(hasAudio ? { audioBitsPerSecond: 128_000 } : {}),
    });
  } catch (err) {
    canvasStream.getTracks().forEach((t) => t.stop());
    preparedAudio?.cleanup();
    throw err;
  }

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  // Paint a first frame before starting the recorder to avoid a black flash
  paintFrame(ctx, layout, timeline, 0);

  recorder.start();
  preparedAudio?.start();

  const result = await new Promise<RecapVideoResult>((resolve, reject) => {
    const stopAll = () => {
      canvasStream.getTracks().forEach((t) => t.stop());
      preparedAudio?.cleanup();
    };

    recorder.onerror = (e: Event) => {
      stopAll();
      const err = (e as ErrorEvent).error;
      reject(err instanceof Error ? err : new Error("MediaRecorder error"));
    };
    recorder.onstop = () => {
      stopAll();
      const blob = new Blob(chunks, { type: mime.mimeType });
      resolve({
        blob,
        mimeType: mime.mimeType,
        extension: mime.extension,
        format,
        hasAudio,
      });
    };

    const startWall = performance.now();
    let stopped = false;

    const tick = () => {
      if (stopped) return;
      const elapsed = (performance.now() - startWall) / 1000;
      const t = Math.min(elapsed, timeline.totalDuration);
      paintFrame(ctx, layout, timeline, t);
      const progress = Math.min(1, t / timeline.totalDuration);
      try {
        options.onProgress?.(progress);
      } catch {
        // ignore listener errors
      }
      if (elapsed >= timeline.totalDuration) {
        stopped = true;
        // Hold last frame briefly so the final frame is captured cleanly
        setTimeout(() => {
          try {
            recorder.stop();
          } catch (err) {
            stopAll();
            reject(err);
          }
        }, 250);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  return result;
}
