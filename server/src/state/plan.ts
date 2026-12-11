import type { PlanOfficialReading, PlanResponse, PlanStatus, PlanWindow } from '@shared/contract';
import { thresholdOf } from './budgetWatch';

// Plan Max: ventana de sesion de 5 horas y semana. Funciones puras (sin DB ni archivos): reciben la serie de
// consumo local por minuto (valor equivalente API), las lecturas oficiales y la hora, y devuelven ventanas,
// calibracion y porcentajes. state/planWatch.ts las alimenta desde la DB y ~/.claude.json.

export const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
export const SESSION_MS = 5 * HOUR_MS;
export const WEEK_MS = 7 * DAY_MS;
/**
 * Anthropic baja el inicio de la ventana de 5 h a la decena de minutos (no a la hora en punto como ccusage):
 * en los datos de este equipo 6 de 7 ventanas oficiales empiezan justo en la decena del primer mensaje
 * posterior al reinicio anterior (12:41:32 -> 12:40, 17:58:56 -> 17:50, 21:07:45 -> 21:00...).
 */
export const SESSION_GRID_MS = 10 * MINUTE_MS;
/** una lectura con menos % no tiene senal para calibrar */
export const MIN_CALIBRATION_PERCENT = 5;
/** la calibracion es la mediana de las ultimas lecturas validas */
export const CALIBRATION_SAMPLES = 10;
/**
 * una lectura de sesion solo calibra si este equipo tuvo consumo en los primeros 30 min de la ventana: si la
 * abrio otro equipo (o claude.ai), el consumo local se queda corto y el USD por 1 % saldria muy bajo
 */
export const LOCAL_START_SLACK_MS = 30 * MINUTE_MS;
/** el ritmo se mide en saltos de 5 min: el snapshot no cambia en cada lectura si no hubo gasto nuevo */
export const BURN_STEP_MS = 5 * MINUTE_MS;
/** dos reinicios a menos de esto son la misma ventana (las lecturas traen milisegundos sueltos) */
const SAME_END_MS = 2 * MINUTE_MS;

export type PlanWindowKind = 'session' | 'weekly';

/** % de una ventana a una hora dada */
export interface WindowReading {
  kind: PlanWindowKind;
  /** 'oficial': cachedUsageUtilization de Claude Code · 'limite': rechazo por limite en un transcript (= 100 %) */
  source: 'oficial' | 'limite';
  at: number;
  percent: number;
  /** reinicio de la ventana (epoch ms) */
  endsAt: number;
}

/** consumo local de un minuto */
export interface UsageMinute {
  /** inicio del minuto (epoch ms) */
  t: number;
  /** primer mensaje real del minuto (sin el gasto oculto cs:); null si solo hubo gasto oculto */
  first: number | null;
  usd: number;
  tokens: number;
}

export interface Span {
  start: number;
  end: number;
}

export interface SessionSpan extends Span {
  usd: number;
  tokens: number;
  /** la ventana sale de una lectura oficial (y no de la deduccion por el primer mensaje) */
  official: boolean;
}

export interface Calibration {
  /** USD equivalentes que valen 1 %; null sin muestras validas */
  usdPerPercent: number | null;
  samples: number;
}

export const NO_CALIBRATION: Calibration = { usdPerPercent: null, samples: 0 };

export function durationOf(kind: PlanWindowKind): number {
  return kind === 'session' ? SESSION_MS : WEEK_MS;
}

/** al minuto mas cercano: los reinicios oficiales traen milisegundos sueltos (05:50:00.029) */
export function roundMinute(ms: number): number {
  return Math.round(ms / MINUTE_MS) * MINUTE_MS;
}

export function floorToSessionGrid(ts: number): number {
  return Math.floor(ts / SESSION_GRID_MS) * SESSION_GRID_MS;
}

function cents(usd: number): number {
  return Math.round(usd * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

/** primer indice con t >= from (la serie va ordenada) */
function lowerBound(series: readonly UsageMinute[], from: number): number {
  let lo = 0;
  let hi = series.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((series[mid] as UsageMinute).t < from) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** consumo de los minutos que empiezan en [from, to) */
export function sumMinutes(series: readonly UsageMinute[], from: number, to: number): { usd: number; tokens: number } {
  let usd = 0;
  let tokens = 0;
  for (let i = lowerBound(series, from); i < series.length; i++) {
    const m = series[i] as UsageMinute;
    if (m.t >= to) break;
    usd += m.usd;
    tokens += m.tokens;
  }
  return { usd, tokens };
}

/** la semana que contiene `now`, corrida de 7 en 7 dias desde un reinicio oficial */
export function weekSpan(anchorEnd: number, now: number): Span {
  const k = Math.floor((now - anchorEnd) / WEEK_MS) + 1;
  const end = anchorEnd + k * WEEK_MS;
  return { start: end - WEEK_MS, end };
}

/**
 * Ventanas de 5 h con consumo local, en orden. Si el mensaje cae en una ventana oficial conocida, esa es la
 * ventana; si no, empieza en la decena de minutos de ese primer mensaje (nunca antes del fin de la anterior)
 * y dura 5 h, recortada si choca con una oficial posterior. Una ventana oficial vigente sin consumo de este
 * equipo (la abrio otro) tambien entra, con 0 USD.
 */
export function sessionSpans(series: readonly UsageMinute[], official: readonly Span[], now: number): SessionSpan[] {
  const offs = [...official].sort((a, b) => a.start - b.start);
  const out: SessionSpan[] = [];
  let cur: SessionSpan | null = null;
  for (const m of series) {
    if (m.t > now) break;
    if (cur && (m.first ?? m.t) < cur.end) {
      cur.usd += m.usd;
      cur.tokens += m.tokens;
      continue;
    }
    // gasto oculto (cs:) fuera de una ventana: no abre ninguna
    const ts = m.first;
    if (ts === null) continue;
    const off = offs.find((o) => o.start <= ts && ts < o.end);
    let span: Span;
    if (off) {
      span = { start: off.start, end: off.end };
    } else {
      const start = Math.max(floorToSessionGrid(ts), cur?.end ?? -Infinity);
      const next = offs.find((o) => o.start > start);
      span = { start, end: Math.min(start + SESSION_MS, next?.start ?? Infinity) };
    }
    cur = { ...span, usd: m.usd, tokens: m.tokens, official: off !== undefined };
    out.push(cur);
  }
  const live = offs.find((o) => o.start <= now && now < o.end);
  if (live && !out.some((s) => Math.abs(s.end - live.end) < SAME_END_MS)) {
    out.push({ start: live.start, end: live.end, usd: 0, tokens: 0, official: true });
    out.sort((a, b) => a.start - b.start);
  }
  return out;
}

/** ventana de 5 h en curso; null si no hubo actividad desde que termino la ultima */
export function currentSpan<T extends Span>(spans: readonly T[], now: number): T | null {
  for (let i = spans.length - 1; i >= 0; i--) {
    const s = spans[i] as T;
    if (s.start <= now && now < s.end) return s;
  }
  return null;
}

/**
 * USD por 1 % de una lectura: consumo local en [inicio de su ventana, hora de la lectura] / %. null sin senal
 * (% bajo, sin consumo local) o, en la sesion, si la ventana la abrio otro equipo.
 */
export function calibrationSample(r: WindowReading, localUsd: number, firstLocal: number | null): number | null {
  if (!(r.percent >= MIN_CALIBRATION_PERCENT) || !(localUsd > 0)) return null;
  if (r.kind === 'session') {
    const start = r.endsAt - SESSION_MS;
    if (firstLocal === null || firstLocal - start > LOCAL_START_SLACK_MS) return null;
  }
  return localUsd / r.percent;
}

/** mediana de las ultimas CALIBRATION_SAMPLES muestras validas (por hora de la lectura) */
export function calibrate(samples: ReadonlyArray<{ at: number; usdPerPercent: number | null }>): Calibration {
  const valid = samples
    .filter((s): s is { at: number; usdPerPercent: number } => s.usdPerPercent !== null && Number.isFinite(s.usdPerPercent) && s.usdPerPercent > 0)
    .sort((a, b) => b.at - a.at)
    .slice(0, CALIBRATION_SAMPLES)
    .map((s) => s.usdPerPercent);
  return { usdPerPercent: median(valid), samples: valid.length };
}

/** la lectura mas reciente de esa ventana (mismo reinicio) tomada antes de `until` */
export function readingFor(readings: readonly WindowReading[], kind: PlanWindowKind, end: number, until: number): WindowReading | null {
  let best: WindowReading | null = null;
  for (const r of readings) {
    if (r.kind !== kind || Math.abs(r.endsAt - end) >= SAME_END_MS || r.at > until) continue;
    if (!best || r.at > best.at) best = r;
  }
  return best;
}

/**
 * % de una ventana hasta `until`. Con lectura de esta ventana: la lectura + lo consumido despues / USD por 1 %
 * ('oficial' si no se consumio nada despues). Sin lectura: consumo de la ventana / USD por 1 % ('estimado').
 * Sin calibracion ni lectura: null.
 */
export function windowPercent(
  series: readonly UsageMinute[],
  span: Span,
  reading: WindowReading | null,
  usdPerPercent: number | null,
  until: number,
): { percent: number | null; source: PlanWindow['source'] } {
  if (reading) {
    // el minuto de la lectura queda antes: no se sabe que parte fue despues
    const after = sumMinutes(series, Math.floor(reading.at / MINUTE_MS) * MINUTE_MS + MINUTE_MS, until).usd;
    if (after < 0.005) return { percent: reading.percent, source: 'oficial' };
    // sin calibracion la lectura es un piso: ya se consumio algo mas
    if (usdPerPercent === null) return { percent: reading.percent, source: 'estimado' };
    return { percent: reading.percent + after / usdPerPercent, source: 'estimado' };
  }
  if (usdPerPercent === null) return { percent: null, source: null };
  return { percent: sumMinutes(series, span.start, until).usd / usdPerPercent, source: 'estimado' };
}

/** al ritmo dado, cuando llega al 100 % si eso pasa antes del reinicio; null si alcanza o no se sabe */
export function limitEta(percent: number | null, percentPerHour: number | null, from: number, resetsAt: number): number | null {
  if (percent === null || percentPerHour === null || !(percentPerHour > 0) || percent >= 100) return null;
  const at = from + ((100 - percent) / percentPerHour) * HOUR_MS;
  return at < resetsAt ? Math.ceil(at / MINUTE_MS) * MINUTE_MS : null;
}

export const NO_WINDOW: PlanWindow = {
  startsAt: null,
  resetsAt: null,
  percent: null,
  source: null,
  usedUsd: 0,
  tokens: 0,
  threshold: 0,
  hitsLimitAt: null,
};

function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function nextLocalDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface PlanInput {
  now: number;
  /** consumo local por minuto, en orden; debe cubrir al menos los ultimos 7 dias + 10 h */
  series: readonly UsageMinute[];
  /** lecturas oficiales y de limite (cualquier orden); endsAt ya redondeado al minuto */
  readings: readonly WindowReading[];
  /** ultima lectura de Claude Code, para mostrarla tal cual */
  official: PlanOfficialReading | null;
  /** semanales por modelo de la lectura vigente */
  weeklyByModel: PlanStatus['weeklyByModel'];
  tier: string | null;
  session: Calibration;
  weekly: Calibration;
}

export interface PlanComputed {
  status: PlanStatus;
  sessions: PlanResponse['sessions'];
  week: PlanResponse['week'];
}

export function buildPlan(input: PlanInput): PlanComputed {
  const { now, series, readings } = input;
  const step = Math.floor(now / BURN_STEP_MS) * BURN_STEP_MS;
  const stepEnd = step + BURN_STEP_MS;
  const burnUsd = sumMinutes(series, stepEnd - HOUR_MS, stepEnd).usd;
  // la semana se mide al ritmo del ultimo dia: el de la ultima hora sube y baja demasiado
  const dayPaceUsd = sumMinutes(series, stepEnd - DAY_MS, stepEnd).usd / 24;
  const untilNow = now + 1;

  const makeWindow = (kind: PlanWindowKind, span: Span, cal: Calibration, paceUsd: number): PlanWindow => {
    const until = Math.min(span.end, untilNow);
    const used = sumMinutes(series, span.start, until);
    const reading = readingFor(readings, kind, span.end, now);
    const { percent, source } = windowPercent(series, span, reading, cal.usdPerPercent, until);
    const perHour = cal.usdPerPercent !== null ? paceUsd / cal.usdPerPercent : null;
    const eta = limitEta(percent, perHour, step, span.end);
    return {
      startsAt: iso(span.start),
      resetsAt: iso(span.end),
      percent: percent === null ? null : round1(percent),
      source,
      usedUsd: cents(used.usd),
      tokens: used.tokens,
      threshold: percent === null ? 0 : thresholdOf(percent / 100),
      hitsLimitAt: eta === null ? null : iso(eta),
    };
  };

  // ---- sesion de 5 h ----
  const officialSpans: Span[] = [];
  for (const r of readings) {
    if (r.kind !== 'session' || officialSpans.some((s) => Math.abs(s.end - r.endsAt) < SAME_END_MS)) continue;
    officialSpans.push({ start: r.endsAt - SESSION_MS, end: r.endsAt });
  }
  const spans = sessionSpans(series, officialSpans, now);
  const current = currentSpan(spans, now);
  const session = current ? makeWindow('session', current, input.session, burnUsd) : NO_WINDOW;

  // ---- semana: anclada al ultimo reinicio semanal oficial ----
  let anchor: WindowReading | null = null;
  for (const r of readings) if (r.kind === 'weekly' && (!anchor || r.at > anchor.at)) anchor = r;
  const week = anchor ? weekSpan(anchor.endsAt, now) : null;
  let weekly: PlanWindow;
  if (week) {
    weekly = makeWindow('weekly', week, input.weekly, dayPaceUsd);
  } else {
    // sin reinicio conocido: los ultimos 7 dias, sin porcentaje
    const rolling = sumMinutes(series, now - WEEK_MS, untilNow);
    weekly = { ...NO_WINDOW, usedUsd: cents(rolling.usd), tokens: rolling.tokens };
  }

  // ---- ventanas de los ultimos 7 dias, la mas nueva primero ----
  const sessions: PlanResponse['sessions'] = spans
    .filter((s) => s.end > now - WEEK_MS && s.start <= now)
    .reverse()
    .map((s) => {
      const until = Math.min(s.end, untilNow);
      const reading = readingFor(readings, 'session', s.end, until);
      const { percent } = windowPercent(series, s, reading, input.session.usdPerPercent, until);
      const used = sumMinutes(series, s.start, until);
      return {
        startsAt: iso(s.start),
        endsAt: iso(s.end),
        usedUsd: cents(used.usd),
        tokens: used.tokens,
        percent: percent === null ? null : round1(percent),
        current: s === current,
      };
    });

  // ---- consumo por dia local desde el ultimo reinicio semanal ----
  const days: PlanResponse['week'] = [];
  const from = week ? week.start : now - WEEK_MS;
  for (let d0 = startOfLocalDay(from); d0 <= now; d0 = nextLocalDay(d0)) {
    const used = sumMinutes(series, Math.max(d0, from), Math.min(nextLocalDay(d0), untilNow));
    const w = input.weekly.usdPerPercent;
    days.push({
      date: localDate(d0),
      usedUsd: cents(used.usd),
      tokens: used.tokens,
      percent: w === null ? null : round1(used.usd / w),
    });
  }

  const today = sumMinutes(series, startOfLocalDay(now), untilNow);
  const status: PlanStatus = {
    mode: 'max',
    tier: input.tier,
    session,
    weekly,
    weeklyByModel: input.weeklyByModel,
    official: input.official,
    calibrated: input.session.usdPerPercent !== null || input.weekly.usdPerPercent !== null,
    todayUsd: cents(today.usd),
    burnPerHourUsd: cents(burnUsd),
    burnPercentPerHour: input.session.usdPerPercent === null ? null : round1(burnUsd / input.session.usdPerPercent),
  };
  return { status, sessions, week: days };
}

// ---- avisos del sistema al cruzar 50/75/90/100 % ----

/** lo ultimo avisado de cada ventana: una sola vez por ventana (su reinicio) y umbral */
export interface PlanNotified {
  session: { key: string; threshold: number } | null;
  weekly: { key: string; threshold: number } | null;
}

export interface PlanNotice {
  title: string;
  body: string;
}

const clockFmt = new Intl.DateTimeFormat('es-CO', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayFmt = new Intl.DateTimeFormat('es-CO', { weekday: 'short', day: 'numeric', month: 'short' });

/** "17:50" (hora local) */
export function clockLabel(ms: number): string {
  return clockFmt.format(new Date(ms));
}

/** "sáb, 15 nov" -> "sáb 15 nov" (hora local) */
export function dayLabel(ms: number): string {
  return dayFmt.format(new Date(ms)).replace(/[.,]/g, '').replace(/\s+/g, ' ').trim();
}

/** texto del aviso de una ventana al cruzar un umbral */
export function planNotice(kind: PlanWindowKind, w: PlanWindow): PlanNotice {
  const pct = Math.round(w.percent ?? 0);
  const name = kind === 'session' ? 'Sesión de 5 h' : 'Semana';
  const reset = w.resetsAt ? Date.parse(w.resetsAt) : null;
  let when = '';
  if (reset !== null) {
    when = kind === 'session' ? ` Se reinicia a las ${clockLabel(reset)}.` : ` Se reinicia el ${dayLabel(reset)} a las ${clockLabel(reset)}.`;
  }
  const estimated = w.source === 'estimado' ? ' Cifra estimada con el consumo de este equipo.' : '';
  if (w.threshold >= 100) {
    return { title: `Colmena: ${name} al ${pct} %`, body: `Llegaste al límite.${when}${estimated}` };
  }
  return { title: `Colmena: ${name} al ${pct} %`, body: `${when.trim()}${estimated}`.trim() };
}

/**
 * Que avisar y que guardar. Cada ventana se identifica por su reinicio: al cruzar un umbral mas alto que el
 * ya avisado en esa ventana sale un aviso (solo el del umbral mas alto); si la estimacion baja no se vuelve
 * a avisar el mismo umbral. Sin ventana abierta se conserva lo guardado.
 */
export function planNotices(status: PlanStatus, prev: PlanNotified | null): { notices: PlanNotice[]; next: PlanNotified } {
  const notices: PlanNotice[] = [];
  const next: PlanNotified = { session: prev?.session ?? null, weekly: prev?.weekly ?? null };
  for (const kind of ['session', 'weekly'] as const) {
    const w = status[kind];
    if (!w.resetsAt) continue;
    const saved = next[kind];
    const done = saved && saved.key === w.resetsAt ? saved.threshold : 0;
    if (w.threshold > done) notices.push(planNotice(kind, w));
    next[kind] = { key: w.resetsAt, threshold: Math.max(done, w.threshold) };
  }
  return { notices, next };
}
