import fs from 'node:fs';
import type { PlanMode } from '@shared/contract';

// Lectura de ~/.claude.json (junto a la carpeta de Claude). Colmena solo LEE: nunca escribe ahi ni llama a
// Anthropic, y no abre .credentials.json. De este archivo solo usa dos cosas: el nivel de la cuenta
// (oauthAccount.userRateLimitTier, para el modo automatico) y la ultima lectura de consumo que guardo Claude
// Code (cachedUsageUtilization). Nada mas sale de aqui: ni correo, ni ids de cuenta, ni tokens.

type Rec = Record<string, unknown>;

function isRecord(v: unknown): v is Rec {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** ISO o epoch (s o ms) a epoch ms; null si no se entiende */
function timeOf(v: unknown): number | null {
  if (typeof v === 'string' && v.length > 0) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  const n = num(v);
  if (n === null || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}

export interface WindowValue {
  /** % usado segun Anthropic */
  percent: number;
  /** cuando se reinicia (epoch ms) */
  resetsAt: number;
}

/** ultima lectura de consumo que guardo Claude Code */
export interface UsageReading {
  /** cuando la guardo (epoch ms) */
  fetchedAt: number;
  session: WindowValue | null;
  weekly: WindowValue | null;
  /** semanales por modelo (p.ej. Opus, Sonnet o el que reporte limits[].scope.model) */
  byModel: Array<{ model: string; percent: number; resetsAt: number | null }>;
}

export interface ClaudeAccountInfo {
  /** oauthAccount.userRateLimitTier tal cual (p.ej. 'default_claude_max_5x'); null si no esta */
  rateLimitTier: string | null;
  reading: UsageReading | null;
}

export const EMPTY_ACCOUNT: ClaudeAccountInfo = { rateLimitTier: null, reading: null };

/** { utilization, resets_at } de cachedUsageUtilization.utilization.<clave> */
function windowOf(v: unknown): WindowValue | null {
  if (!isRecord(v)) return null;
  const percent = num(v.utilization) ?? num(v.percent);
  const resetsAt = timeOf(v.resets_at ?? v.resetsAt);
  if (percent === null || resetsAt === null) return null;
  return { percent, resetsAt };
}

/** limits[] con kind 'session' | 'weekly_all' | 'weekly_scoped' (forma nueva; respaldo de five_hour/seven_day) */
function limitOf(limits: unknown, kind: string): WindowValue | null {
  if (!Array.isArray(limits)) return null;
  for (const l of limits) {
    if (isRecord(l) && l.kind === kind) {
      const w = windowOf({ utilization: l.percent, resets_at: l.resets_at });
      if (w) return w;
    }
  }
  return null;
}

function modelName(raw: string): string {
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function byModelOf(u: Rec): UsageReading['byModel'] {
  const out: UsageReading['byModel'] = [];
  const seen = new Set<string>();
  const push = (model: string, percent: number | null, resetsAt: number | null): void => {
    const key = model.trim().toLowerCase();
    if (!key || percent === null || seen.has(key)) return;
    seen.add(key);
    out.push({ model: model.trim(), percent, resetsAt });
  };
  if (Array.isArray(u.limits)) {
    for (const l of u.limits) {
      if (!isRecord(l) || l.kind !== 'weekly_scoped') continue;
      const scope = isRecord(l.scope) ? l.scope : null;
      const model = scope && isRecord(scope.model) ? scope.model : null;
      const name = model && typeof model.display_name === 'string' ? model.display_name : null;
      if (name) push(name, num(l.percent), timeOf(l.resets_at));
    }
  }
  for (const [key, label] of [
    ['seven_day_opus', 'opus'],
    ['seven_day_sonnet', 'sonnet'],
  ] as const) {
    const w = isRecord(u[key]) ? (u[key] as Rec) : null;
    if (w) push(modelName(label), num(w.utilization), timeOf(w.resets_at));
  }
  return out;
}

/** cachedUsageUtilization -> lectura; null si falta o cambio de forma */
export function readingOf(cached: unknown): UsageReading | null {
  if (!isRecord(cached)) return null;
  const fetchedAt = timeOf(cached.fetchedAtMs);
  const u = cached.utilization;
  if (fetchedAt === null || !isRecord(u)) return null;
  const session = windowOf(u.five_hour) ?? limitOf(u.limits, 'session');
  const weekly = windowOf(u.seven_day) ?? limitOf(u.limits, 'weekly_all');
  if (!session && !weekly) return null;
  return { fetchedAt, session, weekly, byModel: byModelOf(u) };
}

/** contenido de ~/.claude.json -> lo que usa Colmena; null si no es JSON (p.ej. a medio escribir) */
export function parseClaudeJson(text: string): ClaudeAccountInfo | null {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(root)) return null;
  const account = isRecord(root.oauthAccount) ? root.oauthAccount : null;
  const tier = account && typeof account.userRateLimitTier === 'string' ? account.userRateLimitTier : null;
  return { rateLimitTier: tier, reading: readingOf(root.cachedUsageUtilization) };
}

/** 'max' o 'pro' como palabra dentro del nivel ('default_claude_max_5x', 'claude_pro'...) = suscripcion */
const SUBSCRIPTION_RE = /(?:^|[^a-z])(max|pro)(?:[^a-z]|$)/i;

/** modo automatico: suscripcion (Max o Pro) -> 'max'; cualquier otra cosa o sin dato -> 'tope' */
export function autoPlanMode(rateLimitTier: string | null): PlanMode {
  return rateLimitTier !== null && SUBSCRIPTION_RE.test(rateLimitTier) ? 'max' : 'tope';
}

/** nombre legible del plan: 'Max 5x', 'Max 20x', 'Max', 'Pro'; null si no se deduce */
export function tierLabel(rateLimitTier: string | null): string | null {
  if (!rateLimitTier) return null;
  const m = SUBSCRIPTION_RE.exec(rateLimitTier);
  if (!m?.[1]) return null;
  if (m[1].toLowerCase() === 'pro') return 'Pro';
  const x = /max[_-]?(\d+)x/i.exec(rateLimitTier);
  return x ? `Max ${x[1]}x` : 'Max';
}

/** relee el archivo como mucho cada 30 s, y solo si cambio su mtime o su tamano */
export const CLAUDE_JSON_CHECK_MS = 30_000;

/**
 * Lector tolerante: si el archivo no existe queda vacio; si esta a medio escribir o roto conserva lo ultimo
 * bueno y lo vuelve a intentar en la siguiente revision. El intervalo se mide con el reloj de pared
 * (performance.now): es para no gastar CPU, no depende de la hora logica del servidor.
 */
export class ClaudeJsonReader {
  private info: ClaudeAccountInfo = EMPTY_ACCOUNT;
  private lastCheck = -Infinity;
  private mtimeMs = -1;
  private size = -1;

  constructor(
    readonly file: string,
    private readonly wall: () => number = () => performance.now(),
  ) {}

  /** lo ultimo leido; revisa el archivo si toca (o siempre con force) */
  read(force = false): ClaudeAccountInfo {
    const t = this.wall();
    if (!force && t - this.lastCheck < CLAUDE_JSON_CHECK_MS) return this.info;
    this.lastCheck = t;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(this.file);
    } catch {
      // no existe (o no se puede leer): sin cuenta ni lectura
      this.info = EMPTY_ACCOUNT;
      this.mtimeMs = -1;
      this.size = -1;
      return this.info;
    }
    if (stat.mtimeMs === this.mtimeMs && stat.size === this.size) return this.info;
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch {
      return this.info;
    }
    const parsed = parseClaudeJson(text);
    // roto o a medio escribir: se queda lo anterior y no se marca como leido para reintentar
    if (!parsed) return this.info;
    this.info = parsed;
    this.mtimeMs = stat.mtimeMs;
    this.size = stat.size;
    return this.info;
  }
}
