// Plan Max: la sesion de 5 horas y la semana. Logica pura (tono por umbral, textos de reinicio y el aviso);
// lo dibujan la barra de arriba (TopBar), el aviso (BudgetBanner), la vista ligera y la pestana Plan.
// Todas las horas son locales: el usuario lee "17:50" en su reloj.
import type { PlanStatus, PlanWindow } from '@shared/contract';
import { formatTokens, formatUsd, pad2 } from './format';

/** ok: normal · warn: desde 75 % (ambar) · over: desde 90 % (rojo) */
export type PlanTone = 'ok' | 'warn' | 'over';

export type PlanKind = 'session' | 'weekly';

export const PLAN_LABEL: Record<PlanKind, string> = { session: 'Sesión de 5 h', weekly: 'Semana' };

/** el porcentaje como se muestra (entero): el tono y el aviso usan este, asi "90 %" nunca sale en ambar */
export function roundPercent(percent: number | null): number | null {
  return percent === null || !Number.isFinite(percent) ? null : Math.max(0, Math.round(percent));
}

export function planTone(percent: number | null): PlanTone {
  const p = roundPercent(percent);
  if (p === null) return 'ok';
  if (p >= 90) return 'over';
  if (p >= 75) return 'warn';
  return 'ok';
}

/** "~42 %" si es estimado · "42 %" si es oficial · "<1 %" · "—" sin dato */
export function formatPlanPercent(percent: number | null, source: PlanWindow['source']): string {
  if (percent === null || !Number.isFinite(percent)) return '—';
  const p = roundPercent(percent) ?? 0;
  const text = percent > 0 && p === 0 ? '<1 %' : `${p} %`;
  return source === 'estimado' ? `~${text}` : text;
}

/** hay ventana abierta (actividad desde el ultimo reinicio) */
export function windowOpen(w: Pick<PlanWindow, 'startsAt'>): boolean {
  return w.startsAt !== null;
}

/** relleno del medidor (0..100): lo que pasa de 100 se queda en 100 */
export function meterPct(percent: number | null): number {
  return percent === null || !Number.isFinite(percent) ? 0 : Math.min(100, Math.max(0, percent));
}

/** parte de la ventana que ya paso (0..1); null sin inicio o sin reinicio conocidos */
export function elapsedRatio(w: Pick<PlanWindow, 'startsAt' | 'resetsAt'>, nowMs: number): number | null {
  if (!w.startsAt || !w.resetsAt) return null;
  const start = Date.parse(w.startsAt);
  const end = Date.parse(w.resetsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return Math.min(1, Math.max(0, (nowMs - start) / (end - start)));
}

/**
 * Tiempo que falta, redondeado hacia arriba al minuto (nunca dice "0 min" antes de tiempo):
 * "2 h 13 min" · "2 h" · "45 min" · "1 min" · "3 d 4 h" (un dia o mas)
 */
export function formatCountdown(ms: number): string {
  const totalMin = Math.max(1, Math.ceil(ms / 60_000));
  const days = Math.floor(totalMin / 1_440);
  const hours = Math.floor((totalMin % 1_440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  if (hours > 0) return mins > 0 ? `${hours} h ${mins} min` : `${hours} h`;
  return `${mins} min`;
}

/** "reinicia en 2 h 13 min" · "reinicia ahora" (ya paso la hora y el servidor aun no abrio otra) · null sin hora */
export function resetInText(resetsAt: string | null, nowMs: number): string | null {
  if (!resetsAt) return null;
  const at = Date.parse(resetsAt);
  if (!Number.isFinite(at)) return null;
  const left = at - nowMs;
  return left <= 0 ? 'reinicia ahora' : `reinicia en ${formatCountdown(left)}`;
}

const WEEKDAYS_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** dias locales entre hoy y la fecha (0 hoy, 1 manana, -1 ayer) */
function dayOffset(target: Date, nowMs: number): number {
  const now = new Date(nowMs);
  const a = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const b = Date.UTC(target.getFullYear(), target.getMonth(), target.getDate());
  return Math.round((b - a) / 86_400_000);
}

const clock = (d: Date): string => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

/** corto, para la barra: "hoy 17:00" · "mañana 17:00" · "dom 17:00" · "17 nov 17:00" (a una semana o mas) */
export function shortWhen(iso: string | null, nowMs: number): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const off = dayOffset(d, nowMs);
  const day =
    off === 0
      ? 'hoy'
      : off === 1
        ? 'mañana'
        : off > 1 && off < 7
          ? WEEKDAYS_SHORT[d.getDay()]
          : `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
  return `${day} ${clock(d)}`;
}

/** en una frase: "a las 17:50" · "mañana a las 01:10" · "el dom a las 17:00" · "el 17 nov a las 17:00" */
export function atWhen(iso: string | null, nowMs: number): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const off = dayOffset(d, nowMs);
  const time = `a las ${clock(d)}`;
  if (off === 0) return time;
  if (off === 1) return `mañana ${time}`;
  if (off > 1 && off < 7) return `el ${WEEKDAYS_SHORT[d.getDay()]} ${time}`;
  return `el ${d.getDate()} ${MONTHS_SHORT[d.getMonth()]} ${time}`;
}

// ---- panel del plan ----

const dateKey = (d: Date): string => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** "hoy 12:00 – 17:00" · "ayer 08:00 – 13:00" · "mar 11 08:00 – 13:00" (dia de inicio, horas locales) */
export function sessionRange(startsAt: string, endsAt: string, nowMs: number): string {
  const a = new Date(startsAt);
  const b = new Date(endsAt);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return '—';
  const off = dayOffset(a, nowMs);
  const day = off === 0 ? 'hoy' : off === -1 ? 'ayer' : `${WEEKDAYS_SHORT[a.getDay()]} ${a.getDate()}`;
  return `${day} ${clock(a)} – ${clock(b)}`;
}

export interface PlanDay {
  /** 'YYYY-MM-DD' local */
  date: string;
  /** "lun 10" */
  label: string;
  usedUsd: number;
  tokens: number;
  percent: number | null;
  today: boolean;
  /** dia de la ventana que aun no llega */
  future: boolean;
}

/**
 * Dias de la semana en curso, del dia del ultimo reinicio al del proximo (una ventana de 7 dias que empieza
 * a media tarde toca 8 dias de calendario). Los que no trae el servidor quedan en cero (o por venir).
 */
export function planWeekDays(
  week: ReadonlyArray<{ date: string; usedUsd: number; tokens: number; percent: number | null }>,
  weekly: Pick<PlanWindow, 'startsAt' | 'resetsAt'> | null,
  nowMs: number,
): PlanDay[] {
  const parse = (key: string): Date | null => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  };
  const startIso = weekly?.startsAt ?? null;
  const first = startIso ? new Date(startIso) : week[0] ? parse(week[0].date) : null;
  if (!first || Number.isNaN(first.getTime())) return [];
  const start = new Date(first.getFullYear(), first.getMonth(), first.getDate());
  const endIso = weekly?.resetsAt ?? null;
  const last = endIso ? new Date(endIso) : null;
  const span =
    last && !Number.isNaN(last.getTime())
      ? Math.round((Date.UTC(last.getFullYear(), last.getMonth(), last.getDate()) - Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())) / 86_400_000) + 1
      : 7;
  const days = Math.min(8, Math.max(1, span));
  const byDate = new Map(week.map((d) => [d.date, d]));
  const today = dateKey(new Date(nowMs));
  return Array.from({ length: days }, (_, i) => {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const key = dateKey(d);
    const row = byDate.get(key);
    return {
      date: key,
      label: `${WEEKDAYS_SHORT[d.getDay()]} ${d.getDate()}`,
      usedUsd: row?.usedUsd ?? 0,
      tokens: row?.tokens ?? 0,
      percent: row?.percent ?? null,
      today: key === today,
      future: !row && key > today,
    };
  });
}

/**
 * Frase de estado de la tarjeta del plan (vista ligera): la dice la ventana mas cargada.
 * ok "Vas bien" · warn "Cerca del límite" (75 %) · over "Casi al tope" (90 %) o "Llegaste al tope" (100 %)
 */
export function planHeadline(
  plan: Pick<PlanStatus, 'session' | 'weekly'>,
  nowMs: number,
): { tone: PlanTone; label: string; detail: string | null } {
  const open = (['session', 'weekly'] as const).filter((k) => windowOpen(plan[k]) && plan[k].percent !== null);
  const worst = open.reduce<PlanKind | null>(
    (best, k) => (best === null || (roundPercent(plan[k].percent) ?? 0) > (roundPercent(plan[best].percent) ?? 0) ? k : best),
    null,
  );
  if (worst === null) {
    // ventanas abiertas pero sin porcentaje: no se sabe si va bien, lo dice
    if (windowOpen(plan.session) || windowOpen(plan.weekly)) {
      return { tone: 'ok', label: 'Sin porcentaje aún', detail: 'falta una lectura oficial' };
    }
    return { tone: 'ok', label: 'Vas bien', detail: 'sin sesión abierta' };
  }
  const w = plan[worst];
  const tone = planTone(w.percent);
  const name = worst === 'session' ? 'sesión' : 'semana';
  const reset = atWhen(w.resetsAt, nowMs);
  if ((roundPercent(w.percent) ?? 0) >= 100) {
    return { tone, label: 'Llegaste al tope', detail: reset ? `la ${name} reinicia ${reset}` : `de la ${name}` };
  }
  if (tone === 'over') return { tone, label: 'Casi al tope', detail: `${name} al ${formatPlanPercent(w.percent, w.source)}` };
  if (tone === 'warn') return { tone, label: 'Cerca del límite', detail: `${name} al ${formatPlanPercent(w.percent, w.source)}` };
  return { tone, label: 'Vas bien', detail: windowOpen(plan.session) ? 'con margen en la sesión y la semana' : 'sin sesión abierta' };
}

// ---- segmentos de la barra de arriba ----

export const SOURCE_TEXT: Record<'oficial' | 'estimado', string> = {
  oficial: 'lectura oficial de Claude Code',
  estimado: 'estimado con tu consumo local',
};

export interface PlanSegText {
  /** "~42 %" · "sin sesión abierta" · "sin uso" */
  value: string;
  /** "reinicia en 2 h 13 min" (sesion) · "dom 17:00" (semana) */
  reset: string | null;
  /** "al tope a las 16:40" (solo la sesion, si llega antes del reinicio) */
  hit: string | null;
  /** todo junto, para el title y el aria-label del boton */
  title: string;
}

/** textos de un segmento de la barra (sesion o semana) */
export function planSegText(
  kind: PlanKind,
  w: PlanWindow,
  nowMs: number,
  byModel: PlanStatus['weeklyByModel'] = [],
): PlanSegText {
  const name = kind === 'session' ? 'Sesión de 5 horas' : 'Semana';
  if (!windowOpen(w)) {
    const why =
      kind === 'session'
        ? 'sin sesión abierta. La próxima empieza con tu siguiente mensaje a Claude'
        : 'sin uso desde el último reinicio';
    return { value: kind === 'session' ? 'sin sesión abierta' : 'sin uso', reset: null, hit: null, title: `${name}: ${why}. Abrir el plan` };
  }
  const value = formatPlanPercent(w.percent, w.source);
  const left = resetInText(w.resetsAt, nowMs);
  // la semana, corto ("dom 17:00"): el "se reinicia" completo va en el title
  const reset = kind === 'session' ? left : shortWhen(w.resetsAt, nowMs);
  const hitAt = atWhen(w.hitsLimitAt, nowMs);
  const resetAt = atWhen(w.resetsAt, nowMs);
  const inText = kind === 'session' && left?.startsWith('reinicia en ') ? ` (${left.slice('reinicia '.length)})` : '';
  const parts = [
    w.percent === null
      ? `${name}: aún sin porcentaje (abre /usage en Claude Code para la primera lectura)`
      : `${name}: ${value}${w.source ? ` (${SOURCE_TEXT[w.source]})` : ''}`,
    resetAt ? `se reinicia ${resetAt}${inText}` : null,
    `consumo ${formatUsd(w.usedUsd)} en valor equivalente API, ${formatTokens(w.tokens)} tokens`,
    hitAt ? `a este ritmo llega al tope ${hitAt}` : null,
    ...byModel.map((m) => `${m.model}: ${Math.round(m.percent)} %`),
  ].filter((p): p is string => p !== null);
  return {
    value,
    reset,
    hit: kind === 'session' && hitAt ? `al tope ${hitAt}` : null,
    title: `${parts.join(' · ')}. Abrir el plan`,
  };
}

// ---- aviso ----

/** lo que ya se aviso de cada ventana: la ventana (por su reinicio) y el umbral mas alto visto */
export interface PlanSeenWindow {
  id: string;
  level: 90 | 100;
}

export interface PlanSeen {
  session: PlanSeenWindow | null;
  weekly: PlanSeenWindow | null;
}

export const EMPTY_PLAN_SEEN: PlanSeen = { session: null, weekly: null };

export interface PlanNotice {
  kind: PlanKind;
  /** ventana a la que se refiere (para recordarla al cerrar el aviso) */
  id: string;
  level: 90 | 100;
  tone: PlanTone;
  title: string;
  detail: string;
}

/** identidad de la ventana: su reinicio (o su inicio si no se sabe cuando reinicia) */
export function windowId(w: Pick<PlanWindow, 'startsAt' | 'resetsAt'>): string {
  return w.resetsAt ?? w.startsAt ?? '';
}

/**
 * Misma ventana aunque el reinicio se mueva un poco entre la estimacion y la lectura oficial: dos ventanas
 * de 5 horas distintas quedan a 5 horas o mas, asi que menos de una hora de diferencia es la misma.
 */
export function sameWindow(a: string, b: string): boolean {
  if (a === b) return true;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(ta - tb) < 3_600_000;
}

/** umbral de aviso alcanzado: 100, 90 o 0 (nada que avisar) */
export function alertLevel(w: Pick<PlanWindow, 'percent' | 'threshold'>): 0 | 90 | 100 {
  const p = roundPercent(w.percent);
  if (p !== null) return p >= 100 ? 100 : p >= 90 ? 90 : 0;
  return w.threshold >= 100 ? 100 : w.threshold >= 90 ? 90 : 0;
}

function noticeFor(kind: PlanKind, w: PlanWindow, level: 90 | 100, nowMs: number): PlanNotice {
  const pct = formatPlanPercent(w.percent, w.source);
  const reset = atWhen(w.resetsAt, nowMs);
  const resetLine = reset ? `Se reinicia ${reset}.` : 'Todavía no se sabe cuándo se reinicia.';
  const hit = level < 100 ? atWhen(w.hitsLimitAt, nowMs) : null;
  const name = kind === 'session' ? 'la sesión de 5 h' : 'la semana';
  return {
    kind,
    id: windowId(w),
    level,
    tone: 'over',
    title: level >= 100 ? `Llegaste al tope de ${name} (${pct})` : `${PLAN_LABEL[kind]} al ${pct}`,
    detail: hit ? `${resetLine} A este ritmo llega al tope ${hit}.` : resetLine,
  };
}

/**
 * El aviso mas importante que aun no se cerro: primero un tope (100 %), luego un 90 %; a igual umbral, la
 * sesion antes que la semana. Una vez por ventana y umbral; null si no hay nada nuevo que decir.
 */
export function planNotice(plan: Pick<PlanStatus, 'session' | 'weekly'>, seen: PlanSeen | null, nowMs: number): PlanNotice | null {
  const known = seen ?? EMPTY_PLAN_SEEN;
  const pending: PlanNotice[] = [];
  for (const kind of ['session', 'weekly'] as const) {
    const w = plan[kind];
    if (!windowOpen(w)) continue;
    const level = alertLevel(w);
    if (level === 0) continue;
    const prev = known[kind];
    if (prev && sameWindow(prev.id, windowId(w)) && prev.level >= level) continue;
    pending.push(noticeFor(kind, w, level, nowMs));
  }
  pending.sort((a, b) => b.level - a.level);
  return pending[0] ?? null;
}

/** lo visto despues de cerrar ese aviso (solo esa ventana: la otra puede tener el suyo pendiente) */
export function markPlanNotice(seen: PlanSeen | null, notice: Pick<PlanNotice, 'kind' | 'id' | 'level'>): PlanSeen {
  return { ...(seen ?? EMPTY_PLAN_SEEN), [notice.kind]: { id: notice.id, level: notice.level } };
}

/** lee lo guardado en localStorage sin confiar en su forma */
export function parsePlanSeen(raw: unknown): PlanSeen {
  const pick = (v: unknown): PlanSeenWindow | null => {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    return typeof o.id === 'string' && (o.level === 90 || o.level === 100) ? { id: o.id, level: o.level } : null;
  };
  if (!raw || typeof raw !== 'object') return EMPTY_PLAN_SEEN;
  const o = raw as Record<string, unknown>;
  return { session: pick(o.session), weekly: pick(o.weekly) };
}
