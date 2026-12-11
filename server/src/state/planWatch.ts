import type { PlanMode, PlanOfficialReading, PlanResponse, PlanStatus } from '@shared/contract';
import type { Db } from '../db/connection';
import { autoPlanMode, ClaudeJsonReader, tierLabel, type ClaudeAccountInfo, type UsageReading } from './claudeJson';
import {
  buildPlan,
  calibrate,
  calibrationSample,
  durationOf,
  NO_CALIBRATION,
  roundMinute,
  SESSION_MS,
  WEEK_MS,
  type Calibration,
  type PlanComputed,
  type PlanWindowKind,
  type UsageMinute,
  type WindowReading,
} from './plan';
import type { Settings } from './settings';

/** la serie por minuto cubre la semana + margen para encadenar las ventanas de 5 h */
const SERIES_SPAN_MS = WEEK_MS + 2 * SESSION_MS;
/** lecturas mas viejas que esto ya no calibran (precios, modelos y plan cambian) */
const CALIBRATION_WINDOW_MS = 35 * 24 * 60 * 60_000;
/** el sweep (5 s) y cada lote de ingesta piden refrescar: el calculo corre como mucho cada 4 s */
const RECOMPUTE_MS = 4_000;
/** la calibracion (sumas exactas por lectura) se rehace cada minuto o cuando llega una lectura nueva */
const RECALIBRATE_MS = 60_000;

const MINUTES_SQL = `
  SELECT (ts / 60000) * 60000 AS t,
         MIN(CASE WHEN message_id NOT LIKE 'cs:%' THEN ts END) AS first,
         COALESCE(SUM(cost_usd), 0) AS usd,
         COALESCE(SUM(input + output + cache_read + cache_write_5m + cache_write_1h), 0) AS tokens
  FROM usage WHERE ts >= ? AND ts < ? GROUP BY t ORDER BY t`;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export interface PlanWatchDeps {
  db: Db;
  settings: Settings;
  /** ~/.claude.json (junto a la carpeta de Claude) */
  claudeJsonPath: string;
  clock: () => number;
  /** reloj de pared para los intervalos de relectura (pruebas) */
  wall?: () => number;
}

/**
 * Estado vivo del plan Max. Como BudgetWatch: se recalcula en settle()/sweep (refresh) y el snapshot lee el
 * resultado. En modo 'tope' solo relee ~/.claude.json (modo automatico) y guarda lecturas nuevas.
 */
export class PlanWatch {
  private readonly reader: ClaudeJsonReader;
  private readonly wall: () => number;
  private readonly minutes;
  private readonly sumBetween;
  private readonly insertReading;
  private readonly readingsSince;
  private readonly latestOfficial;
  private readonly limitHits;
  private custom: PlanMode | null;
  private computed: PlanComputed | null = null;
  private lastCompute = -Infinity;
  private lastCalibrate = -Infinity;
  private readings: WindowReading[] = [];
  private cal: Record<PlanWindowKind, Calibration> = { session: NO_CALIBRATION, weekly: NO_CALIBRATION };
  private knownFetchedAt: number | null = null;

  constructor(private readonly deps: PlanWatchDeps) {
    this.reader = new ClaudeJsonReader(deps.claudeJsonPath, deps.wall);
    this.wall = deps.wall ?? (() => performance.now());
    const db = deps.db;
    this.minutes = db.prepare<[number, number], UsageMinute>(MINUTES_SQL);
    this.sumBetween = db.prepare<[number, number], { usd: number; first: number | null }>(
      `SELECT COALESCE(SUM(cost_usd), 0) AS usd, MIN(CASE WHEN message_id NOT LIKE 'cs:%' THEN ts END) AS first
       FROM usage WHERE ts >= ? AND ts < ?`,
    );
    this.insertReading = db.prepare<[string, string, string, number, number, number, number]>(
      `INSERT OR IGNORE INTO plan_readings (id, source, kind, at, percent, starts_at, ends_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    this.readingsSince = db.prepare<[number], { kind: string; at: number; percent: number; ends_at: number }>(
      `SELECT kind, at, percent, ends_at FROM plan_readings WHERE source = 'oficial' AND at >= ? ORDER BY at`,
    );
    this.latestOfficial = db.prepare<[], { at: number; kind: string; percent: number }>(
      `SELECT at, kind, percent FROM plan_readings
       WHERE source = 'oficial' AND at = (SELECT MAX(at) FROM plan_readings WHERE source = 'oficial')`,
    );
    // rechazos por limite que la ingesta guardo con su ventana (ingest/signals.ts rateLimitOf)
    this.limitHits = db.prepare<[number], { ts: number; data: string | null }>(
      `SELECT ts, data FROM session_events WHERE kind = 'api_error' AND ts >= ? AND data LIKE '%"limit"%'`,
    );
    this.custom = deps.settings.planMode();
    // la primera lectura es inmediata: el primer snapshot ya sale en el modo correcto
    this.persist(this.reader.read(true).reading);
  }

  private info(): ClaudeAccountInfo {
    return this.reader.read();
  }

  /** modo activo (barato: lo llaman las reglas en cada consulta) */
  mode(): PlanMode {
    return this.custom ?? autoPlanMode(this.info().rateLimitTier);
  }

  modeSource(): 'auto' | 'custom' {
    return this.custom === null ? 'auto' : 'custom';
  }

  /** null = volver al automatico */
  setMode(mode: PlanMode | null): { mode: PlanMode; source: 'auto' | 'custom' } {
    this.deps.settings.setPlanMode(mode);
    this.custom = mode;
    this.computed = null;
    return { mode: this.mode(), source: this.modeSource() };
  }

  /** relee ~/.claude.json si toca y, en modo 'max', recalcula (como mucho cada 4 s salvo force) */
  refresh(force = false): void {
    const info = this.reader.read(force);
    this.persist(info.reading);
    if (this.mode() !== 'max') {
      this.computed = null;
      return;
    }
    const t = this.wall();
    if (!force && this.computed && t - this.lastCompute < RECOMPUTE_MS) return;
    this.computed = this.compute(info, force);
    this.lastCompute = t;
  }

  /** estado para el snapshot; null en modo 'tope' */
  status(): PlanStatus | null {
    if (this.mode() !== 'max') return null;
    if (!this.computed) this.refresh(true);
    return this.computed?.status ?? null;
  }

  /** GET /api/plan: siempre recien calculado */
  response(): PlanResponse {
    const info = this.reader.read();
    this.persist(info.reading);
    const c = this.compute(info, false);
    const mode = this.mode();
    return {
      mode,
      modeSource: this.modeSource(),
      status: mode === 'max' ? c.status : null,
      sessions: c.sessions,
      week: c.week,
      calibration: {
        sessionUsdPerPercent: roundUsd(this.cal.session.usdPerPercent),
        weeklyUsdPerPercent: roundUsd(this.cal.weekly.usdPerPercent),
        samples: this.cal.session.samples + this.cal.weekly.samples,
        sessionSamples: this.cal.session.samples,
        weeklySamples: this.cal.weekly.samples,
      },
    };
  }

  /** guarda una lectura nueva de Claude Code (cambio fetchedAt); es lo que calibra el USD por 1 % */
  private persist(r: UsageReading | null): void {
    if (!r || r.fetchedAt === this.knownFetchedAt) return;
    this.knownFetchedAt = r.fetchedAt;
    let added = 0;
    for (const kind of ['session', 'weekly'] as const) {
      const w = r[kind];
      if (!w) continue;
      const end = roundMinute(w.resetsAt);
      // una lectura de una ventana que ya habia terminado al tomarla no dice nada de ella
      if (end <= r.fetchedAt) continue;
      added += this.insertReading.run(`oficial:${r.fetchedAt}:${kind}`, 'oficial', kind, r.fetchedAt, w.percent, end - durationOf(kind), end).changes;
    }
    if (added > 0) this.lastCalibrate = -Infinity;
  }

  private recalibrate(now: number): void {
    const since = now - CALIBRATION_WINDOW_MS;
    const readings: WindowReading[] = this.readingsSince.all(since).flatMap((r) =>
      r.kind === 'session' || r.kind === 'weekly'
        ? [{ kind: r.kind, source: 'oficial' as const, at: r.at, percent: r.percent, endsAt: r.ends_at }]
        : [],
    );
    readings.push(...this.hits(since));
    this.readings = readings;
    const samples: Record<PlanWindowKind, Array<{ at: number; usdPerPercent: number | null }>> = { session: [], weekly: [] };
    for (const r of readings) {
      if (r.at > now) continue;
      const s = this.sumBetween.get(r.endsAt - durationOf(r.kind), r.at + 1);
      samples[r.kind].push({ at: r.at, usdPerPercent: calibrationSample(r, s?.usd ?? 0, s?.first ?? null) });
    }
    this.cal = { session: calibrate(samples.session), weekly: calibrate(samples.weekly) };
  }

  /**
   * Rechazos de la ventana de 5 h ("You've hit your 5-hour limit") = la sesion llego al 100 % a esa hora. El
   * primero de cada ventana es una lectura mas. Los semanales no se usan: en este equipo el rechazo semanal
   * venia de un tope por modelo con otro reinicio que la semana general, y no se distinguen.
   */
  private hits(since: number): WindowReading[] {
    const first = new Map<number, number>();
    for (const row of this.limitHits.all(since)) {
      let limit: unknown;
      try {
        limit = (JSON.parse(row.data ?? 'null') as { limit?: unknown } | null)?.limit;
      } catch {
        continue;
      }
      if (!limit || typeof limit !== 'object') continue;
      const { type, resetsAt } = limit as { type?: unknown; resetsAt?: unknown };
      if (type !== 'five_hour' || typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) continue;
      const end = roundMinute(resetsAt);
      if (row.ts < end - SESSION_MS || row.ts >= end) continue;
      const prev = first.get(end);
      if (prev === undefined || row.ts < prev) first.set(end, row.ts);
    }
    return [...first].map(([endsAt, at]) => ({ kind: 'session', source: 'limite', at, percent: 100, endsAt }));
  }

  private official(reading: UsageReading | null): PlanOfficialReading | null {
    if (reading) {
      return {
        fetchedAt: iso(reading.fetchedAt),
        sessionPercent: reading.session?.percent ?? null,
        weeklyPercent: reading.weekly?.percent ?? null,
      };
    }
    // sin archivo (o sin la clave): la ultima que se guardo
    const rows = this.latestOfficial.all();
    const first = rows[0];
    if (!first) return null;
    return {
      fetchedAt: iso(first.at),
      sessionPercent: rows.find((r) => r.kind === 'session')?.percent ?? null,
      weeklyPercent: rows.find((r) => r.kind === 'weekly')?.percent ?? null,
    };
  }

  private compute(info: ClaudeAccountInfo, forceCalibration: boolean): PlanComputed {
    const now = this.deps.clock();
    const t = this.wall();
    if (forceCalibration || t - this.lastCalibrate >= RECALIBRATE_MS) {
      this.recalibrate(now);
      this.lastCalibrate = t;
    }
    const reading = info.reading;
    const weeklyByModel = (reading?.byModel ?? [])
      .filter((m) => m.resetsAt === null || m.resetsAt > now)
      .map((m) => ({ model: m.model, percent: m.percent, resetsAt: m.resetsAt === null ? null : iso(roundMinute(m.resetsAt)) }));
    return buildPlan({
      now,
      series: this.minutes.all(now - SERIES_SPAN_MS, now + 1),
      readings: this.readings,
      official: this.official(reading),
      weeklyByModel,
      tier: tierLabel(info.rateLimitTier),
      session: this.cal.session,
      weekly: this.cal.weekly,
    });
  }
}

function roundUsd(v: number | null): number | null {
  return v === null ? null : Math.round(v * 10_000) / 10_000;
}
