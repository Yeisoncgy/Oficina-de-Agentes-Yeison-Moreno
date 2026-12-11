// Modo plan Max: lo puro de lib/plan (cuenta regresiva, tono por umbral, textos de la barra y del aviso, dias de
// la semana) y, montados en jsdom, la barra de arriba en modo Max y el demo sin pedidos al servidor. Horas
// locales armadas con new Date(a, m, d, h, min): las pruebas no dependen de la zona horaria. Sin JSX.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { OfficeSnapshot, PlanStatus, PlanWindow, TokenBreakdown } from '@shared/contract';
import { TopBar } from '@/hud/TopBar';
import { tourSteps } from '@/hud/onboarding/tourSteps';
import {
  alertLevel,
  atWhen,
  formatCountdown,
  formatPlanPercent,
  markPlanNotice,
  parsePlanSeen,
  planHeadline,
  planNotice,
  planSegText,
  planTone,
  planWeekDays,
  resetInText,
  sameWindow,
  sessionRange,
  shortWhen,
} from '@/lib/plan';
import { createMockPlan, createMockSnapshot, demoPlanFrom } from '@/scene/mock';
import { useOfficeStore } from '@/state/store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** jueves 12 nov 2026, 15:37 local */
const NOW = new Date(2026, 10, 12, 15, 37).getTime();
const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).toISOString();

function win(partial: Partial<PlanWindow> = {}): PlanWindow {
  return {
    startsAt: at(12, 12, 50),
    resetsAt: at(12, 17, 50),
    percent: 42,
    source: 'estimado',
    usedUsd: 35.7,
    tokens: 23_000_000,
    threshold: 0,
    hitsLimitAt: null,
    ...partial,
  };
}

function plan(session: Partial<PlanWindow> = {}, weekly: Partial<PlanWindow> = {}): PlanStatus {
  return {
    mode: 'max',
    tier: 'Max 5x',
    session: win(session),
    weekly: win({ startsAt: at(8, 17), resetsAt: at(15, 17), percent: 18, source: 'oficial', usedUsd: 169, ...weekly }),
    weeklyByModel: [],
    official: { fetchedAt: at(12, 14, 5), sessionPercent: 38, weeklyPercent: 18 },
    calibrated: true,
    todayUsd: 12.3,
    burnPerHourUsd: 3.4,
    burnPercentPerHour: 4,
  };
}

describe('cuenta regresiva al reinicio', () => {
  it('horas y minutos, redondeando al minuto de arriba', () => {
    expect(formatCountdown((2 * 60 + 13) * 60_000)).toBe('2 h 13 min');
    expect(formatCountdown((2 * 60 + 12) * 60_000 + 20_000)).toBe('2 h 13 min');
    expect(formatCountdown(2 * 3_600_000)).toBe('2 h');
    expect(formatCountdown(45 * 60_000)).toBe('45 min');
    expect(formatCountdown(20_000)).toBe('1 min');
    expect(formatCountdown(0)).toBe('1 min');
  });

  it('a un dia o mas cuenta dias y horas', () => {
    expect(formatCountdown((3 * 24 + 4) * 3_600_000)).toBe('3 d 4 h');
    expect(formatCountdown(2 * 24 * 3_600_000)).toBe('2 d');
  });

  it('"reinicia en ..." desde la hora de reinicio; ya pasada, "reinicia ahora"; sin hora, nada', () => {
    expect(resetInText(at(12, 17, 50), NOW)).toBe('reinicia en 2 h 13 min');
    expect(resetInText(at(12, 15, 30), NOW)).toBe('reinicia ahora');
    expect(resetInText(null, NOW)).toBeNull();
    expect(resetInText('no es fecha', NOW)).toBeNull();
  });
});

describe('cuando: hoy, mañana, dia de la semana', () => {
  it('corto para la barra', () => {
    expect(shortWhen(at(12, 17), NOW)).toBe('hoy 17:00');
    expect(shortWhen(at(13, 1, 10), NOW)).toBe('mañana 01:10');
    expect(shortWhen(at(15, 17), NOW)).toBe('dom 17:00');
    expect(shortWhen(at(20, 9), NOW)).toBe('20 nov 09:00');
    expect(shortWhen(null, NOW)).toBeNull();
  });

  it('en una frase', () => {
    expect(atWhen(at(12, 16, 40), NOW)).toBe('a las 16:40');
    expect(atWhen(at(13, 1, 10), NOW)).toBe('mañana a las 01:10');
    expect(atWhen(at(15, 17), NOW)).toBe('el dom a las 17:00');
    expect(atWhen(at(10, 14, 5), NOW)).toBe('el 10 nov a las 14:05');
  });
});

describe('tono por umbral', () => {
  it('normal, ambar desde 75 % y rojo desde 90 % (con el porcentaje redondeado que se muestra)', () => {
    expect(planTone(null)).toBe('ok');
    expect(planTone(0)).toBe('ok');
    expect(planTone(74.4)).toBe('ok');
    expect(planTone(74.5)).toBe('warn');
    expect(planTone(89.4)).toBe('warn');
    expect(planTone(89.6)).toBe('over');
    expect(planTone(130)).toBe('over');
  });

  it('porcentaje con "~" si es estimado; sin dato, raya', () => {
    expect(formatPlanPercent(42.2, 'estimado')).toBe('~42 %');
    expect(formatPlanPercent(18, 'oficial')).toBe('18 %');
    expect(formatPlanPercent(103.4, 'oficial')).toBe('103 %');
    expect(formatPlanPercent(0.3, 'estimado')).toBe('~<1 %');
    expect(formatPlanPercent(null, null)).toBe('—');
  });
});

describe('segmentos de la barra', () => {
  it('sesion: porcentaje, cuenta regresiva y "al tope a las" cuando llega antes del reinicio', () => {
    const t = planSegText('session', win({ hitsLimitAt: at(12, 16, 40) }), NOW);
    expect(t.value).toBe('~42 %');
    expect(t.reset).toBe('reinicia en 2 h 13 min');
    expect(t.hit).toBe('al tope a las 16:40');
    expect(t.title).toContain('se reinicia a las 17:50 (en 2 h 13 min)');
    expect(t.title).toContain('a este ritmo llega al tope a las 16:40');
    expect(t.title).toContain('estimado');
  });

  it('semana: cuando reinicia, corto ("dom 17:00"), y las ventanas por modelo en el title', () => {
    const t = planSegText('weekly', plan().weekly, NOW, [{ model: 'Opus', percent: 23.6, resetsAt: at(15, 17) }]);
    expect(t.value).toBe('18 %');
    expect(t.reset).toBe('dom 17:00');
    expect(t.hit).toBeNull();
    expect(t.title).toContain('Opus: 24 %');
  });

  it('sin ventana abierta: "sin sesión abierta" y nada de reinicio', () => {
    const t = planSegText('session', win({ startsAt: null, resetsAt: null, percent: null, source: null }), NOW);
    expect(t.value).toBe('sin sesión abierta');
    expect(t.reset).toBeNull();
    expect(t.title).toMatch(/^Sesión de 5 horas: sin sesión abierta/);
  });

  it('ninguno habla del presupuesto del mes', () => {
    const texts = [planSegText('session', win(), NOW), planSegText('weekly', plan().weekly, NOW)].flatMap((t) => [t.value, t.title, t.reset]);
    expect(texts.join(' ')).not.toMatch(/presupuesto|\$500|tope pasado|del mes/i);
  });
});

describe('aviso de la sesion y de la semana', () => {
  it('nada bajo el 90 %', () => {
    expect(planNotice(plan({ percent: 89.4 }), null, NOW)).toBeNull();
  });

  it('90 %: el texto dice el porcentaje, el reinicio y, si aplica, cuando llega al tope', () => {
    const n = planNotice(plan({ percent: 92, hitsLimitAt: at(12, 16, 40) }), null, NOW);
    expect(n).toMatchObject({ kind: 'session', level: 90, tone: 'over' });
    expect(n?.title).toBe('Sesión de 5 h al ~92 %');
    expect(n?.detail).toBe('Se reinicia a las 17:50. A este ritmo llega al tope a las 16:40.');
  });

  it('100 %: llegaste al tope; la semana dice el dia', () => {
    expect(planNotice(plan({ percent: 104, source: 'oficial' }), null, NOW)?.title).toBe('Llegaste al tope de la sesión de 5 h (104 %)');
    const week = planNotice(plan({}, { percent: 91 }), null, NOW);
    expect(week).toMatchObject({ kind: 'weekly', level: 90 });
    expect(week?.title).toBe('Semana al 91 %');
    expect(week?.detail).toBe('Se reinicia el dom a las 17:00.');
  });

  it('una vez por ventana y umbral: cerrado el 90 % no vuelve; el 100 % si', () => {
    const p = plan({ percent: 93 });
    const first = planNotice(p, null, NOW);
    expect(first).not.toBeNull();
    const seen = markPlanNotice(null, first!);
    expect(planNotice(p, seen, NOW)).toBeNull();
    expect(planNotice(plan({ percent: 96 }), seen, NOW)).toBeNull();
    expect(planNotice(plan({ percent: 100 }), seen, NOW)?.level).toBe(100);
  });

  it('una ventana nueva vuelve a avisar; la misma con el reinicio corrido unos minutos, no', () => {
    const seen = markPlanNotice(null, planNotice(plan({ percent: 93 }), null, NOW)!);
    expect(planNotice(plan({ percent: 93, resetsAt: at(12, 17, 55) }), seen, NOW)).toBeNull();
    const next = plan({ percent: 93, startsAt: at(12, 18), resetsAt: at(12, 23) });
    expect(planNotice(next, seen, NOW)).not.toBeNull();
    expect(sameWindow(at(12, 17, 50), at(12, 18, 20))).toBe(true);
    expect(sameWindow(at(12, 17, 50), at(12, 22, 50))).toBe(false);
  });

  it('primero un tope, luego un 90 %; a igual umbral la sesion; cerrar uno deja el otro pendiente', () => {
    const p = plan({ percent: 91 }, { percent: 100 });
    const first = planNotice(p, null, NOW);
    expect(first).toMatchObject({ kind: 'weekly', level: 100 });
    const second = planNotice(p, markPlanNotice(null, first!), NOW);
    expect(second).toMatchObject({ kind: 'session', level: 90 });
    const both = plan({ percent: 92 }, { percent: 95 });
    expect(planNotice(both, null, NOW)?.kind).toBe('session');
  });

  it('sin ventana abierta no avisa; sin porcentaje usa el umbral del servidor', () => {
    expect(planNotice(plan({ startsAt: null, percent: 95 }), null, NOW)).toBeNull();
    expect(alertLevel({ percent: null, threshold: 90 })).toBe(90);
    expect(alertLevel({ percent: 99.6, threshold: 75 })).toBe(100);
  });

  it('lo guardado se lee sin confiar en su forma', () => {
    expect(parsePlanSeen(null)).toEqual({ session: null, weekly: null });
    expect(parsePlanSeen({ session: { id: 'x', level: 90 }, weekly: { id: 3, level: 90 } })).toEqual({
      session: { id: 'x', level: 90 },
      weekly: null,
    });
    expect(parsePlanSeen({ session: { id: 'x', level: 50 } }).session).toBeNull();
  });
});

describe('panel y vista ligera', () => {
  it('frase de estado: la dice la ventana mas cargada', () => {
    expect(planHeadline(plan(), NOW)).toMatchObject({ tone: 'ok', label: 'Vas bien' });
    expect(planHeadline(plan({ percent: 80 }), NOW)).toMatchObject({ tone: 'warn', label: 'Cerca del límite', detail: 'sesión al ~80 %' });
    expect(planHeadline(plan({}, { percent: 92 }), NOW)).toMatchObject({ tone: 'over', label: 'Casi al tope', detail: 'semana al 92 %' });
    expect(planHeadline(plan({ percent: 101 }), NOW)).toMatchObject({ label: 'Llegaste al tope', detail: 'la sesión reinicia a las 17:50' });
    expect(planHeadline(plan({ percent: null, source: null }, { percent: null, source: null }), NOW).label).toBe('Sin porcentaje aún');
  });

  it('ventana de 5 h reciente: dia e intervalo local', () => {
    expect(sessionRange(at(12, 12, 50), at(12, 17, 50), NOW)).toBe('hoy 12:50 – 17:50');
    expect(sessionRange(at(11, 20), at(12, 1), NOW)).toBe('ayer 20:00 – 01:00');
    expect(sessionRange(at(10, 8), at(10, 13), NOW)).toBe('mar 10 08:00 – 13:00');
  });

  it('semana por dia: del dia del reinicio al del proximo, con hoy marcado y lo que falta por venir', () => {
    const days = planWeekDays(
      [
        { date: '2026-11-08', usedUsd: 10, tokens: 1, percent: 1 },
        { date: '2026-11-12', usedUsd: 40, tokens: 4, percent: 4.2 },
      ],
      { startsAt: at(8, 17), resetsAt: at(15, 17) },
      NOW,
    );
    expect(days.map((d) => d.label)).toEqual(['dom 8', 'lun 9', 'mar 10', 'mié 11', 'jue 12', 'vie 13', 'sáb 14', 'dom 15']);
    expect(days.find((d) => d.today)?.usedUsd).toBe(40);
    expect(days.filter((d) => d.future).map((d) => d.date)).toEqual(['2026-11-13', '2026-11-14', '2026-11-15']);
    expect(days[1]).toMatchObject({ usedUsd: 0, future: false, percent: null });
    expect(planWeekDays([], null, NOW)).toEqual([]);
  });
});

describe('demo', () => {
  it('trae un plan Max de ejemplo: sesion ~42 % estimada y semana ~18 %, sin presupuesto del mes', () => {
    const snap = createMockSnapshot(NOW);
    expect(snap.budget).toBeUndefined();
    expect(snap.plan?.session.source).toBe('estimado');
    expect(snap.plan?.session.percent).toBeGreaterThanOrEqual(40);
    expect(snap.plan?.session.percent).toBeLessThanOrEqual(44);
    expect(Math.round(snap.plan?.weekly.percent ?? 0)).toBe(18);
    // la sesion empezo a la hora en punto y reinicia 5 h despues
    const s = snap.plan!.session;
    expect(Date.parse(s.resetsAt!) - Date.parse(s.startsAt!)).toBe(5 * 3_600_000);
    expect(Date.parse(s.resetsAt!)).toBeGreaterThan(NOW);
  });

  it('?plan= elige el estado del demo; tope quita el plan', () => {
    expect(demoPlanFrom('?demo=1')).toBe('max');
    expect(demoPlanFrom('?demo=1&plan=tope')).toBe('tope');
    expect(demoPlanFrom('?demo=1&plan=libre')).toBe('libre');
    expect(demoPlanFrom('?demo=1&plan=otra')).toBe('max');
    expect(createMockSnapshot(NOW, 'tope').plan).toBeUndefined();
    expect(createMockPlan(NOW, 'libre')?.session.startsAt).toBeNull();
    const alto = createMockPlan(NOW, 'alto');
    expect(alto && planNotice(alto, null, NOW)?.kind).toBe('session');
  });
});

describe('guia', () => {
  const ctx = { name: null, demo: false, rooms: 1, agentId: null, spotlight: true };

  it('con plan Max el paso del gasto habla de la sesion y la semana, no del mes', () => {
    const step = tourSteps({ ...ctx, plan: true }).find((s) => s.id === 'spend');
    expect(step?.target).toEqual({ kind: 'element', selector: '[data-tour="session"], [data-tour="week"], [data-tour="today"]' });
    expect(step?.body.join(' ')).toMatch(/sesión de 5 horas/);
    expect(step?.body.join(' ')).not.toMatch(/mes|presupuesto/);
  });

  it('sin plan queda como estaba', () => {
    const step = tourSteps(ctx).find((s) => s.id === 'spend');
    expect(step?.body[1]).toBe('Clic en la barra del mes para ajustar el presupuesto.');
  });
});

// ---- barra de arriba montada ----

const tokens = (): TokenBreakdown => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 1_200_000 });

function office(partial: Partial<OfficeSnapshot> = {}): OfficeSnapshot {
  return {
    generatedAt: new Date().toISOString(),
    leadRoomId: null,
    rooms: [],
    today: { costUsd: 12.34, tokens: tokens() },
    ...partial,
  };
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
const calls: string[] = [];

function render(element: ReactElement): HTMLDivElement {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const div = document.createElement('div');
  document.body.appendChild(div);
  const r = createRoot(div);
  act(() => r.render(createElement(QueryClientProvider, { client }, element)));
  root = r;
  host = div;
  return div;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      calls.push(new URL(String(input), 'http://127.0.0.1').pathname);
      return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});

afterEach(() => {
  const r = root;
  if (r) act(() => r.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
  useOfficeStore.setState({ snapshot: null, demo: false });
});

describe('barra de arriba en modo Max', () => {
  it('sesion, semana y hoy; sin presupuesto del mes y sin pedirlo al servidor', async () => {
    const now = Date.now();
    const p = createMockPlan(now, 'max', 12.34)!;
    useOfficeStore.setState({ demo: false, snapshot: office({ plan: p }) });
    const view = render(createElement(TopBar));
    await flush();
    const money = view.querySelector('.hud-bar--money');
    const text = money?.textContent ?? '';
    expect(text).toContain('Sesión 5 h');
    expect(text).toMatch(/~4\d %/);
    expect(text).toMatch(/reinicia en \d h/);
    expect(text).toContain('Semana');
    expect(text).toContain('18 %');
    expect(text).toContain('$12,34');
    expect(text).not.toMatch(/presupuesto|\$500|tope pasado/i);
    expect(money?.querySelector('[data-tour="session"]')?.tagName).toBe('BUTTON');
    expect(calls).not.toContain('/api/history/budget');
  });

  it('sin plan vuelve el mes contra el presupuesto (modo tope), que si se pide', async () => {
    useOfficeStore.setState({ demo: false, snapshot: office() });
    render(createElement(TopBar));
    await flush();
    expect(calls).toContain('/api/history/budget');
  });

  it('en demo ninguna cifra sale del servidor: el mes no se pide', async () => {
    useOfficeStore.setState({ demo: true, snapshot: office() });
    const view = render(createElement(TopBar));
    await flush();
    expect(calls).toEqual([]);
    expect(view.querySelector('[data-tour="month"]')?.textContent).toContain('Sin datos');
  });
});
