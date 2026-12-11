import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { PlanResponse, PlanStatus, PlanWindow, RulesResponse } from '@shared/contract';
import { buildApp, createContext, runBackfill } from '../src/app';
import { migrate, openDb, type Db } from '../src/db/connection';
import { rateLimitOf } from '../src/ingest/signals';
import {
  autoPlanMode,
  ClaudeJsonReader,
  EMPTY_ACCOUNT,
  parseClaudeJson,
  tierLabel,
} from '../src/state/claudeJson';
import {
  buildPlan,
  calibrate,
  calibrationSample,
  clockLabel,
  currentSpan,
  LOCAL_START_SLACK_MS,
  NO_CALIBRATION,
  NO_WINDOW,
  planNotices,
  sessionSpans,
  weekSpan,
  windowPercent,
  type UsageMinute,
  type WindowReading,
} from '../src/state/plan';
import { Settings } from '../src/state/settings';
import { Watchdog } from '../src/state/watchdog';
import { line, TempHome } from './helpers';

const H = 60 * 60_000;
const MIN = 60_000;
const at = (iso: string): number => Date.parse(iso);

/** un minuto de consumo con su primer mensaje real */
function m(iso: string, usd: number, tokens = 1000): UsageMinute {
  const ts = at(iso);
  return { t: Math.floor(ts / MIN) * MIN, first: ts, usd, tokens };
}

function session(endIso: string, percent: number, atIso: string, source: WindowReading['source'] = 'oficial'): WindowReading {
  return { kind: 'session', source, at: at(atIso), percent, endsAt: at(endIso) };
}

describe('ventana de 5 h', () => {
  it('empieza en la decena de minutos del primer mensaje y dura 5 h', () => {
    const series = [m('2026-11-09T12:41:32Z', 10), m('2026-11-09T14:00:10Z', 5), m('2026-11-09T17:58:56Z', 3)];
    const spans = sessionSpans(series, [], at('2026-11-09T18:30:00Z'));
    expect(spans.map((s) => [new Date(s.start).toISOString(), new Date(s.end).toISOString(), s.usd])).toEqual([
      ['2026-11-09T12:40:00.000Z', '2026-11-09T17:40:00.000Z', 15],
      ['2026-11-09T17:50:00.000Z', '2026-11-09T22:50:00.000Z', 3],
    ]);
    expect(currentSpan(spans, at('2026-11-09T18:30:00Z'))?.start).toBe(at('2026-11-09T17:50:00Z'));
  });

  it('nunca empieza antes de que termine la anterior', () => {
    // la oficial termina a las :55 (fuera de la decena); el mensaje de las :57 no puede volver a las :50
    const official = [{ start: at('2026-11-10T00:55:00Z'), end: at('2026-11-10T05:55:00Z') }];
    const spans = sessionSpans([m('2026-11-10T01:00:00Z', 1), m('2026-11-10T05:57:00Z', 2)], official, at('2026-11-10T06:00:00Z'));
    expect(spans[1]?.start).toBe(at('2026-11-10T05:55:00Z'));
  });

  it('la ventana oficial manda y recorta la deducida que choca con ella', () => {
    const official = [{ start: at('2026-11-12T14:50:00Z'), end: at('2026-11-12T19:50:00Z') }];
    const series = [m('2026-11-12T10:05:00Z', 4), m('2026-11-12T14:55:00Z', 6)];
    const spans = sessionSpans(series, official, at('2026-11-12T15:30:00Z'));
    expect(spans).toHaveLength(2);
    expect(spans[0]).toMatchObject({ start: at('2026-11-12T10:00:00Z'), end: at('2026-11-12T14:50:00Z'), usd: 4, official: false });
    expect(spans[1]).toMatchObject({ start: at('2026-11-12T14:50:00Z'), end: at('2026-11-12T19:50:00Z'), usd: 6, official: true });
  });

  it('vigente sin consumo de este equipo (la abrio otro): entra con 0 USD', () => {
    const official = [{ start: at('2026-11-12T20:00:00Z'), end: at('2026-11-13T01:00:00Z') }];
    const spans = sessionSpans([m('2026-11-12T10:05:00Z', 4)], official, at('2026-11-12T21:00:00Z'));
    expect(currentSpan(spans, at('2026-11-12T21:00:00Z'))).toMatchObject({ usd: 0, official: true });
  });

  it('vencida y sin actividad despues: no hay ventana abierta', () => {
    const series = [m('2026-11-12T10:05:00Z', 4)];
    const now = at('2026-11-12T16:00:00Z');
    expect(currentSpan(sessionSpans(series, [], now), now)).toBeNull();
    const plan = buildPlan({
      now,
      series,
      readings: [],
      official: null,
      weeklyByModel: [],
      tier: null,
      session: { usdPerPercent: 1, samples: 1 },
      weekly: NO_CALIBRATION,
    });
    expect(plan.status.session).toEqual(NO_WINDOW);
    expect(plan.status.session.startsAt).toBeNull();
    // la ventana vencida sigue en la lista, ya cerrada
    expect(plan.sessions).toEqual([
      expect.objectContaining({ startsAt: '2026-11-12T10:00:00.000Z', endsAt: '2026-11-12T15:00:00.000Z', usedUsd: 4, percent: 4, current: false }),
    ]);
  });

  it('el gasto oculto (sin mensaje real) no abre ventana', () => {
    const hidden: UsageMinute = { t: at('2026-11-12T10:00:00Z'), first: null, usd: 3, tokens: 0 };
    expect(sessionSpans([hidden], [], at('2026-11-12T11:00:00Z'))).toEqual([]);
  });
});

describe('semana', () => {
  const anchor = at('2026-11-15T22:00:00Z');

  it('se ancla al reinicio oficial y se corre de 7 en 7 dias', () => {
    expect(weekSpan(anchor, at('2026-11-13T02:00:00Z'))).toEqual({ start: at('2026-11-08T22:00:00Z'), end: anchor });
    expect(weekSpan(anchor, at('2026-11-16T01:00:00Z')).end).toBe(at('2026-11-22T22:00:00Z'));
    expect(weekSpan(anchor, at('2026-11-30T00:00:00Z')).end).toBe(at('2026-12-06T22:00:00Z'));
    // justo en el reinicio ya es la semana siguiente
    expect(weekSpan(anchor, anchor).start).toBe(anchor);
    // una lectura que mira mas de una semana adelante tambien se corre hacia atras
    expect(weekSpan(anchor, at('2026-11-01T00:00:00Z'))).toEqual({ start: at('2026-10-25T22:00:00Z'), end: at('2026-11-01T22:00:00Z') });
  });
});

describe('calibracion USD por 1 %', () => {
  const r = session('2026-11-11T05:50:00Z', 31, '2026-11-11T03:44:57Z');
  const start = at('2026-11-11T00:50:00Z');

  it('consumo local de la ventana / % oficial; sin senal no calibra', () => {
    expect(calibrationSample(r, 62, start + 5 * MIN)).toBeCloseTo(2, 12);
    expect(calibrationSample({ ...r, percent: 4 }, 62, start)).toBeNull();
    expect(calibrationSample(r, 0, start)).toBeNull();
    // la ventana la abrio otro equipo: lo local se queda corto
    expect(calibrationSample(r, 62, start + LOCAL_START_SLACK_MS + MIN)).toBeNull();
    expect(calibrationSample(r, 62, null)).toBeNull();
    // en la semana no aplica: puede empezar a usarse dias despues del reinicio
    const weekly: WindowReading = { kind: 'weekly', source: 'oficial', at: at('2026-11-11T03:44:57Z'), percent: 18, endsAt: at('2026-11-15T22:00:00Z') };
    expect(calibrationSample(weekly, 1042, at('2026-11-10T00:00:00Z'))).toBeCloseTo(1042 / 18, 12);
  });

  it('mediana de las ultimas 10 validas', () => {
    expect(calibrate([])).toEqual({ usdPerPercent: null, samples: 0 });
    expect(calibrate([{ at: 1, usdPerPercent: 3 }, { at: 2, usdPerPercent: 1 }, { at: 3, usdPerPercent: 2 }])).toEqual({ usdPerPercent: 2, samples: 3 });
    expect(calibrate([{ at: 1, usdPerPercent: 1 }, { at: 2, usdPerPercent: 4 }, { at: 3, usdPerPercent: null }])).toEqual({ usdPerPercent: 2.5, samples: 2 });
    // 12 muestras: las dos mas viejas (100) quedan fuera
    const many = Array.from({ length: 12 }, (_, i) => ({ at: i, usdPerPercent: i < 2 ? 100 : 1 + i / 100 }));
    const c = calibrate(many);
    expect(c.samples).toBe(10);
    expect(c.usdPerPercent).toBeCloseTo((1.06 + 1.07) / 2, 12);
    // un valor raro no mueve la mediana
    expect(calibrate([0.04, 1.4, 1.6, 1.7, 1.8, 1.9].map((v, i) => ({ at: i, usdPerPercent: v }))).usdPerPercent).toBeCloseTo(1.65, 12);
  });
});

describe('estimacion del porcentaje', () => {
  const span = { start: at('2026-11-12T22:00:00Z'), end: at('2026-11-13T03:00:00Z') };
  const reading = session('2026-11-13T03:00:00Z', 40, '2026-11-12T23:00:30Z');
  const before = [m('2026-11-12T22:05:00Z', 10), m('2026-11-12T22:30:00Z', 10)];
  const until = at('2026-11-13T01:50:00Z');

  it('lectura de esta ventana sin consumo despues: oficial', () => {
    expect(windowPercent(before, span, reading, 0.5, until)).toEqual({ percent: 40, source: 'oficial' });
  });

  it('lectura + consumo posterior / USD por 1 %: estimado', () => {
    const series = [...before, m('2026-11-12T23:30:00Z', 5)];
    expect(windowPercent(series, span, reading, 0.5, until)).toEqual({ percent: 50, source: 'estimado' });
    // sin calibracion la lectura queda como piso
    expect(windowPercent(series, span, reading, null, until)).toEqual({ percent: 40, source: 'estimado' });
  });

  it('sin lectura de esta ventana: solo consumo calibrado; sin calibrar, null', () => {
    expect(windowPercent(before, span, null, 0.5, until)).toEqual({ percent: 40, source: 'estimado' });
    expect(windowPercent(before, span, null, null, until)).toEqual({ percent: null, source: null });
  });

  it('plan completo: sesion y semana vigentes, umbral y cuando llega al 100 %', () => {
    const now = at('2026-11-13T01:50:00Z');
    const series = [...before, m('2026-11-12T23:30:00Z', 5), m('2026-11-13T01:20:00Z', 4)];
    const weekly: WindowReading = { kind: 'weekly', source: 'oficial', at: at('2026-11-12T23:00:30Z'), percent: 20, endsAt: at('2026-11-15T22:00:00Z') };
    const plan = buildPlan({
      now,
      series,
      readings: [reading, weekly],
      official: { fetchedAt: '2026-11-12T23:00:30.000Z', sessionPercent: 40, weeklyPercent: 20 },
      weeklyByModel: [],
      tier: 'Max 5x',
      session: { usdPerPercent: 0.5, samples: 1 },
      weekly: { usdPerPercent: 1, samples: 1 },
    });
    const s = plan.status.session;
    expect(s).toMatchObject({
      startsAt: '2026-11-12T22:00:00.000Z',
      resetsAt: '2026-11-13T03:00:00.000Z',
      percent: 58,
      source: 'estimado',
      usedUsd: 29,
      threshold: 50,
    });
    // ultima hora (en saltos de 5 min): 4 USD = 8 %/h -> le falta 42 % -> 5,25 h: pasa despues del reinicio
    expect(plan.status.burnPerHourUsd).toBe(4);
    expect(plan.status.burnPercentPerHour).toBe(8);
    expect(s.hitsLimitAt).toBeNull();
    expect(plan.status.weekly).toMatchObject({ startsAt: '2026-11-08T22:00:00.000Z', resetsAt: '2026-11-15T22:00:00.000Z', percent: 29, source: 'estimado' });
    expect(plan.status.calibrated).toBe(true);
    expect(plan.sessions).toHaveLength(1);
    expect(plan.sessions[0]).toMatchObject({ current: true, percent: 58 });
    expect(plan.week.reduce((a, d) => a + d.usedUsd, 0)).toBeCloseTo(29, 9);
    expect(plan.week[0]?.date).toBe(localDate(at('2026-11-08T22:00:00Z')));

    // a un ritmo mayor llega al 100 % antes del reinicio
    const fast = buildPlan({
      now,
      series: [...series, m('2026-11-13T01:40:00Z', 10)],
      readings: [reading],
      official: null,
      weeklyByModel: [],
      tier: null,
      session: { usdPerPercent: 0.5, samples: 1 },
      weekly: NO_CALIBRATION,
    });
    // 78 %, 14 USD/h = 28 %/h: 22 % mas en ~47 min desde el salto de las 01:50
    expect(fast.status.session.percent).toBe(78);
    expect(fast.status.session.hitsLimitAt).toBe('2026-11-13T02:38:00.000Z');
    expect(fast.status.weekly.startsAt).toBeNull();
    expect(fast.status.weekly.percent).toBeNull();
  });
});

function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function windowOf(patch: Partial<PlanWindow>): PlanWindow {
  return { ...NO_WINDOW, startsAt: '2026-11-13T00:10:00.000Z', resetsAt: '2026-11-13T05:10:00.000Z', usedUsd: 1, ...patch };
}

function planStatus(sessionW: Partial<PlanWindow>, weeklyW: Partial<PlanWindow> = {}): PlanStatus {
  return {
    mode: 'max',
    tier: 'Max 5x',
    session: windowOf(sessionW),
    weekly: windowOf({ startsAt: '2026-11-08T22:00:00.000Z', resetsAt: '2026-11-15T22:00:00.000Z', ...weeklyW }),
    weeklyByModel: [],
    official: null,
    calibrated: true,
    todayUsd: 0,
    burnPerHourUsd: 0,
    burnPercentPerHour: null,
  };
}

describe('avisos de las ventanas', () => {
  it('una sola vez por ventana y umbral (el mas alto cruzado)', () => {
    let saved = null as ReturnType<typeof planNotices>['next'] | null;
    const step = (s: PlanStatus): string[] => {
      const r = planNotices(s, saved);
      saved = r.next;
      return r.notices.map((n) => `${n.title} | ${n.body}`);
    };
    const reset = clockLabel(at('2026-11-13T05:10:00Z'));
    expect(step(planStatus({ percent: 52, threshold: 50, source: 'oficial' }))).toEqual([`Colmena: Sesión de 5 h al 52 % | Se reinicia a las ${reset}.`]);
    expect(step(planStatus({ percent: 60, threshold: 50 }))).toEqual([]);
    // de 50 a 90 de una: un solo aviso, el de 90
    const ninety = step(planStatus({ percent: 91.4, threshold: 90, source: 'estimado' }));
    expect(ninety).toHaveLength(1);
    expect(ninety[0]).toContain('al 91 %');
    expect(ninety[0]).toContain('estimada');
    // la estimacion baja y vuelve a subir: no se repite
    expect(step(planStatus({ percent: 70, threshold: 50 }))).toEqual([]);
    expect(step(planStatus({ percent: 92, threshold: 90 }))).toEqual([]);
    // ventana nueva: los umbrales vuelven a avisar
    expect(step(planStatus({ percent: 55, threshold: 50, resetsAt: '2026-11-13T10:30:00.000Z' }))).toHaveLength(1);
    // limite y semana
    const full = step(planStatus({ percent: 101, threshold: 100, resetsAt: '2026-11-13T10:30:00.000Z' }, { percent: 76, threshold: 75 }));
    expect(full).toHaveLength(2);
    expect(full[0]).toContain('Llegaste al límite');
    expect(full[1]).toMatch(/^Colmena: Semana al 76 % \| Se reinicia el .+ a las \d\d:\d\d\.$/);
  });

  it('sin ventana abierta no avisa ni olvida lo avisado', () => {
    const prev = { session: { key: '2026-11-13T05:10:00.000Z', threshold: 75 }, weekly: null };
    const r = planNotices(planStatus({ ...NO_WINDOW }), prev);
    expect(r.notices).toHaveLength(0);
    expect(r.next.session).toEqual(prev.session);
  });

  it('el vigilante en modo max avisa de las ventanas y no del presupuesto del mes', () => {
    const db = openDb(':memory:');
    const settings = new Settings(db);
    const sent: string[] = [];
    const state = { plan: planStatus({ percent: 80, threshold: 75 }) as PlanStatus | null };
    const make = () =>
      new Watchdog({
        settings,
        budget: () => {
          throw new Error('en modo max no se mira el presupuesto del mes');
        },
        plan: () => state.plan,
        snapshot: () => ({ generatedAt: '', leadRoomId: null, rooms: [], today: { costUsd: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }),
        clients: () => 1,
        notifier: { notify: (title) => sent.push(title) },
        clock: () => at('2026-11-13T01:00:00Z'),
      });
    make().check();
    make().check();
    expect(sent).toEqual(['Colmena: Sesión de 5 h al 80 %']);
    expect(settings.planNotified()?.session).toEqual({ key: '2026-11-13T05:10:00.000Z', threshold: 75 });
  });
});

describe('~/.claude.json', () => {
  const sample = {
    oauthAccount: { userRateLimitTier: 'default_claude_max_5x', emailAddress: 'no-se-usa@example.com' },
    cachedUsageUtilization: {
      fetchedAtMs: at('2026-11-11T03:44:57.215Z'),
      utilization: {
        five_hour: { utilization: 31, resets_at: '2026-11-11T05:50:00.029367+00:00' },
        seven_day: { utilization: 18, resets_at: '2026-11-15T22:00:00.029386+00:00' },
        seven_day_opus: null,
        seven_day_sonnet: { utilization: 4, resets_at: '2026-11-15T22:00:00+00:00' },
        limits: [
          { kind: 'session', percent: 31, resets_at: '2026-11-11T05:50:00.029367+00:00' },
          { kind: 'weekly_scoped', percent: 6, resets_at: '2026-11-15T22:00:00.029553+00:00', scope: { model: { display_name: 'Fable' } } },
        ],
      },
    },
  };

  it('lee el nivel y la ultima lectura; tolera claves de mas y de menos', () => {
    const info = parseClaudeJson(JSON.stringify(sample));
    expect(info?.rateLimitTier).toBe('default_claude_max_5x');
    expect(info?.reading).toEqual({
      fetchedAt: at('2026-11-11T03:44:57.215Z'),
      session: { percent: 31, resetsAt: at('2026-11-11T05:50:00.029Z') },
      weekly: { percent: 18, resetsAt: at('2026-11-15T22:00:00.029Z') },
      byModel: [
        { model: 'Fable', percent: 6, resetsAt: at('2026-11-15T22:00:00.029Z') },
        { model: 'Sonnet', percent: 4, resetsAt: at('2026-11-15T22:00:00Z') },
      ],
    });
    // forma nueva sin five_hour/seven_day: sale de limits[]
    const onlyLimits = parseClaudeJson(
      JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: 1, utilization: { limits: [{ kind: 'weekly_all', percent: 9, resets_at: 1794769200 }] } } }),
    );
    expect(onlyLimits?.reading?.weekly).toEqual({ percent: 9, resetsAt: 1794769200000 });
    expect(onlyLimits?.reading?.session).toBeNull();
    expect(parseClaudeJson('{}')).toEqual({ rateLimitTier: null, reading: null });
    expect(parseClaudeJson(JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: 'x', utilization: 3 } }))?.reading).toBeNull();
  });

  it('roto, a medio escribir o ausente', () => {
    expect(parseClaudeJson('{"oauthAccount": {"userRateLim')).toBeNull();
    expect(parseClaudeJson('[]')).toBeNull();
    const home = new TempHome();
    try {
      const file = home.path('.claude.json');
      const reader = new ClaudeJsonReader(file);
      expect(reader.read(true)).toBe(EMPTY_ACCOUNT);
      home.write('.claude.json', JSON.stringify(sample));
      expect(reader.read(true).rateLimitTier).toBe('default_claude_max_5x');
      // a medio escribir: se queda lo ultimo bueno
      fs.writeFileSync(file, '{"oauthAccount": {"userRateLimitTier": "def');
      expect(reader.read(true).reading?.session?.percent).toBe(31);
      // sin force no se relee antes de 30 s
      home.write('.claude.json', JSON.stringify({ oauthAccount: { userRateLimitTier: 'default_raven' } }));
      expect(reader.read().rateLimitTier).toBe('default_claude_max_5x');
      expect(reader.read(true).rateLimitTier).toBe('default_raven');
    } finally {
      home.cleanup();
    }
  });

  it('modo automatico por userRateLimitTier y nombre del plan', () => {
    expect(autoPlanMode('default_claude_max_5x')).toBe('max');
    expect(autoPlanMode('default_claude_max_20x')).toBe('max');
    expect(autoPlanMode('claude_pro')).toBe('max');
    expect(autoPlanMode('default_raven')).toBe('tope');
    expect(autoPlanMode('promo_tier')).toBe('tope');
    expect(autoPlanMode(null)).toBe('tope');
    expect(tierLabel('default_claude_max_5x')).toBe('Max 5x');
    expect(tierLabel('default_claude_max_20x')).toBe('Max 20x');
    expect(tierLabel('claude_max')).toBe('Max');
    expect(tierLabel('default_claude_pro')).toBe('Pro');
    expect(tierLabel('default_raven')).toBeNull();
    expect(tierLabel(null)).toBeNull();
  });
});

describe('rechazo por limite en un transcript', () => {
  it('saca la ventana y su reinicio (segundos -> ms); solo los rechazos', () => {
    const q = { status: 'rejected', resetsAt: 1794246000, rateLimitType: 'five_hour' };
    expect(rateLimitOf({ quotaLimits: q })).toEqual({ type: 'five_hour', resetsAt: 1794246000000 });
    expect(rateLimitOf({ apiErrorParams: { rate_limit_info: { ...q, rateLimitType: 'seven_day' } } })).toEqual({ type: 'seven_day', resetsAt: 1794246000000 });
    expect(rateLimitOf({ quotaLimits: { ...q, status: 'allowed_warning' } })).toBeNull();
    expect(rateLimitOf({ quotaLimits: { ...q, resetsAt: null } })).toBeNull();
    expect(rateLimitOf({ error: 'rate_limit' })).toBeNull();
  });
});

describe('migracion v21', () => {
  it('crea plan_readings y relee solo los transcripts que tenian un rechazo por limite', () => {
    const db: Db = openDb(':memory:');
    const put = db.prepare(`INSERT INTO file_offsets (path_key, path, byte_offset, size, mtime_ms) VALUES (?, ?, 9, 9, 9)`);
    put.run('/p/s1.jsonl', 'con limite');
    put.run('/p/s2.jsonl', 'sin limite');
    db.prepare(`INSERT INTO agents (agent_id, session_id, kind, agent_type, transcript_key) VALUES ('s1', 's1', 'lead', 'lead', '/p/s1.jsonl')`).run();
    db.prepare(`INSERT INTO agents (agent_id, session_id, kind, agent_type, transcript_key) VALUES ('s2', 's2', 'lead', 'lead', '/p/s2.jsonl')`).run();
    const ev = db.prepare(`INSERT INTO session_events (id, session_id, agent_id, ts, kind, data) VALUES (?, ?, ?, 1, 'api_error', ?)`);
    ev.run('e1', 's1', 's1', '{"retryAttempt":null,"maxRetries":null,"category":"rate_limit"}');
    ev.run('e2', 's2', 's2', '{"retryAttempt":null,"maxRetries":null,"category":"server_error"}');
    db.exec(`DROP TABLE plan_readings`);
    db.pragma('user_version = 20');
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(21);
    expect((db.prepare(`SELECT path FROM file_offsets`).all() as Array<{ path: string }>).map((r) => r.path)).toEqual(['sin limite']);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM plan_readings`).get()).toEqual({ n: 0 });
  });
});

describe('modo max de punta a punta', () => {
  const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff';
  const NOW = at('2026-11-13T01:50:00Z');
  let home: TempHome | null = null;

  afterEach(() => {
    home?.cleanup();
    home = null;
  });

  function claudeJson(tier: string): string {
    return JSON.stringify({
      oauthAccount: { userRateLimitTier: tier },
      cachedUsageUtilization: {
        fetchedAtMs: at('2026-11-12T23:00:30Z'),
        utilization: {
          five_hour: { utilization: 40, resets_at: '2026-11-13T03:00:00.029+00:00' },
          seven_day: { utilization: 20, resets_at: '2026-11-15T22:00:00.029+00:00' },
        },
      },
    });
  }

  let seq = 0;
  function usage(db: Db, iso: string, usd: number): void {
    db.prepare(
      `INSERT INTO usage (message_id, agent_id, session_id, ts, model, input, output, cache_read, cache_write_5m, cache_write_1h, speed, cost_usd)
       VALUES (?, 's', 's', ?, 'claude-opus-5-5', 100, 10, 300, 100, 0, NULL, ?)`,
    ).run(`p-${++seq}`, at(iso), usd);
  }

  function setup(tier = 'default_claude_max_5x') {
    home = new TempHome();
    home.write('.claude.json', claudeJson(tier));
    const db = openDb(':memory:');
    // el contexto recotiza la tabla usage al crearse: el consumo de prueba va despues
    const ctx = createContext({ db, claudeHome: home.path('claude'), claudeJsonPath: home.path('.claude.json'), now: () => NOW, log: () => {} });
    // ventana vieja que llego al limite: rechazo a las 13:00 con 70 USD gastados desde las 10:03
    usage(db, '2026-11-12T10:03:00Z', 70);
    db.prepare(`INSERT INTO session_events (id, session_id, agent_id, ts, kind, data) VALUES ('h1', 's', 's', ?, 'api_error', ?)`).run(
      at('2026-11-12T13:00:00Z'),
      JSON.stringify({ retryAttempt: null, maxRetries: null, category: 'rate_limit', limit: { type: 'five_hour', resetsAt: at('2026-11-12T15:00:00Z') } }),
    );
    // ventana en curso: 20 USD antes de la lectura (40 %) y 5 despues
    usage(db, '2026-11-12T22:05:00Z', 10);
    usage(db, '2026-11-12T22:30:00Z', 10);
    usage(db, '2026-11-12T23:30:00Z', 5);
    ctx.planWatch.refresh(true);
    return { ctx, app: buildApp(ctx) };
  }

  it('snapshot con plan y sin budget; reglas y flujos sin tope del mes', async () => {
    const { ctx, app } = setup();
    expect(ctx.planWatch.mode()).toBe('max');
    expect(ctx.planWatch.modeSource()).toBe('auto');
    const snap = ctx.office.build();
    expect(snap.budget).toBeUndefined();
    expect(snap.plan?.tier).toBe('Max 5x');
    // calibracion: sesion = mediana(20/40, 70/100) = 0,6 · semana = (70 + 20)/20 = 4,5
    expect(snap.plan?.session).toMatchObject({ startsAt: '2026-11-12T22:00:00.000Z', resetsAt: '2026-11-13T03:00:00.000Z', source: 'estimado' });
    expect(snap.plan?.session.percent).toBeCloseTo(40 + 5 / 0.6, 1);
    expect(snap.plan?.weekly).toMatchObject({ percent: 21.1, source: 'estimado', resetsAt: '2026-11-15T22:00:00.000Z' });
    expect(snap.plan?.official).toEqual({ fetchedAt: '2026-11-12T23:00:30.000Z', sessionPercent: 40, weeklyPercent: 20 });
    const rules = (await app.inject({ method: 'GET', url: '/api/rules' })).json() as RulesResponse;
    expect(rules.rules.some((r) => r.source === 'budget' || r.budgetCapUsd !== undefined)).toBe(false);
    await app.close();
  });

  it('GET /api/plan: ventanas de la semana, consumo por dia y calibracion', async () => {
    const { app } = setup();
    const res = await app.inject({ method: 'GET', url: '/api/plan' });
    expect(res.statusCode).toBe(200);
    const body = res.json() as PlanResponse;
    expect(body.mode).toBe('max');
    expect(body.status?.mode).toBe('max');
    expect(body.calibration).toEqual({ sessionUsdPerPercent: 0.6, weeklyUsdPerPercent: 4.5, samples: 3, sessionSamples: 2, weeklySamples: 1 });
    expect(body.sessions.map((s) => [s.startsAt, s.current, s.percent])).toEqual([
      ['2026-11-12T22:00:00.000Z', true, 48.3],
      ['2026-11-12T10:00:00.000Z', false, 100],
    ]);
    expect(body.week.reduce((a, d) => a + d.usedUsd, 0)).toBeCloseTo(95, 9);
    await app.close();
  });

  it('PUT /api/settings/plan fija el modo, vuelve a automatico y rechaza otros valores', async () => {
    const { ctx, app } = setup();
    const tope = await app.inject({ method: 'PUT', url: '/api/settings/plan', payload: { mode: 'tope' } });
    expect(tope.json()).toEqual({ mode: 'tope', source: 'custom' });
    const snap = ctx.office.build();
    expect(snap.plan).toBeUndefined();
    expect(snap.budget?.budgetUsd).toBe(500);
    expect(((await app.inject({ method: 'GET', url: '/api/plan' })).json() as PlanResponse).status).toBeNull();
    const auto = await app.inject({ method: 'PUT', url: '/api/settings/plan', payload: { mode: null } });
    expect(auto.json()).toEqual({ mode: 'max', source: 'auto' });
    expect(ctx.office.build().plan).toBeDefined();
    expect((await app.inject({ method: 'PUT', url: '/api/settings/plan', payload: { mode: 'mensual' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/settings/plan', payload: {} })).statusCode).toBe(400);
    // queda guardado: otra instancia arranca en el mismo modo
    await app.inject({ method: 'PUT', url: '/api/settings/plan', payload: { mode: 'tope' } });
    expect(new Settings(ctx.db).planMode()).toBe('tope');
    await app.close();
  });

  it('cuenta sin suscripcion: modo tope automatico, todo como antes', () => {
    const { ctx } = setup('default_raven');
    expect(ctx.planWatch.mode()).toBe('tope');
    const snap = ctx.office.build();
    expect(snap.plan).toBeUndefined();
    expect(snap.budget).toBeDefined();
  });

  it('la ingesta guarda el rechazo por limite con su ventana', async () => {
    home = new TempHome();
    const reject = line({
      type: 'assistant',
      uuid: 'uuid-rechazo',
      timestamp: '2026-11-09T17:29:40.825Z',
      sessionId: SESSION,
      isApiErrorMessage: true,
      error: 'rate_limit',
      quotaLimits: { status: 'rejected', resetsAt: 1794246000, rateLimitType: 'five_hour' },
      message: { id: 'sintetico', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: "You've hit your 5-hour limit" }] },
    });
    home.write(
      `projects/C--demo-plan/${SESSION}.jsonl`,
      line({ type: 'user', uuid: 'u1', timestamp: '2026-11-09T17:29:00.000Z', sessionId: SESSION, cwd: 'C:\\demo\\plan', message: { role: 'user', content: 'pedido' } }) + reject,
    );
    const ctx = createContext({ db: openDb(':memory:'), claudeHome: home.root, claudeJsonPath: home.path('no-existe.json'), now: () => at('2026-11-09T18:00:00Z'), log: () => {} });
    await runBackfill(ctx);
    const row = ctx.db.prepare(`SELECT data FROM session_events WHERE kind = 'api_error'`).get() as { data: string };
    expect(JSON.parse(row.data)).toMatchObject({ category: 'rate_limit', limit: { type: 'five_hour', resetsAt: 1794246000000 } });
    // sin ~/.claude.json: modo tope
    expect(ctx.planWatch.mode()).toBe('tope');
    // la ventana oficial que deja el rechazo aparece en /api/plan
    const body = ctx.planWatch.response();
    expect(body.sessions[0]).toBeUndefined();
    expect(body.calibration.sessionUsdPerPercent).toBeNull();
  });
});
