import { useState, type CSSProperties } from 'react';
import type { PlanResponse, PlanStatus, PlanWindow } from '@shared/contract';
import { formatTokens, formatUsd } from '@/lib/format';
import { filledSegments } from '@/lib/history';
import {
  atWhen,
  elapsedRatio,
  formatCountdown,
  formatPlanPercent,
  meterPct,
  PLAN_LABEL,
  planTone,
  planWeekDays,
  sessionRange,
  shortWhen,
  windowOpen,
  type PlanKind,
  type PlanTone,
} from '@/lib/plan';
import { describeApiError, usePlan, useSetPlanMode } from '@/state/api';
import { useOfficeStore } from '@/state/store';
import { PeriodPicker } from './insights/PeriodPicker';
import { PanelState, SkeletonBlock, TONE_COLOR } from './primitives';
import { useMinuteNow } from './useNow';
import './insights.css';
import './plan.css';

const TRACK_SEGMENTS = 20;
/** sesiones a la vista antes de "Ver todas" */
const SESSIONS_SHOWN = 8;

const STAT_TONE: Record<PlanTone, string> = { ok: '', warn: 'ui-stat--warn', over: 'ui-stat--error' };

/**
 * Pestana "Plan" (Habitos > Gasto) en modo Max: la sesion de 5 horas y la semana en grande, la semana por dia,
 * las sesiones recientes, como se calcula y el selector de modo. Las dos ventanas salen del snapshot (en vivo,
 * igual que la barra de arriba); el resto, de GET /api/plan.
 */
export function PlanTab() {
  const live = useOfficeStore((s) => s.snapshot?.plan ?? null);
  const query = usePlan();
  const data = query.data;
  const now = useMinuteNow();
  const status = live ?? data?.status ?? null;

  if (!status && query.isPending) return <SkeletonBlock rows={3} height={72} />;
  if (!status && query.isError && !data) {
    return (
      <PanelState
        kind="error"
        title="No se pudo cargar el plan"
        text={describeApiError(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  }

  return (
    <div className="flex flex-col gap-7 transition-opacity duration-150" style={{ opacity: query.isPlaceholderData ? 0.5 : 1 }}>
      {status ? (
        <PlanHero status={status} now={now} />
      ) : (
        <PanelState
          kind="empty"
          title="Ahora se mide con el tope mensual"
          text="El presupuesto del mes aparece aquí en cuanto llegue la próxima actualización de la oficina."
        />
      )}
      {status && status.weeklyByModel.length > 0 ? <ByModel status={status} now={now} /> : null}
      {data ? (
        <>
          <WeekDays data={data} weekly={status?.weekly ?? null} now={now} />
          <RecentSessions data={data} now={now} />
        </>
      ) : query.isError ? (
        <PanelState
          kind="error"
          title="No se pudo cargar el detalle del plan"
          text={describeApiError(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <SkeletonBlock rows={2} height={56} />
      )}
      <HowItWorks status={status} data={data} now={now} />
      {/* sin GET /api/plan no se sabe el modo ni de donde sale: el selector espera a tenerlo */}
      {data ? <PlanModeSection data={data} /> : null}
      <p className="ui-hint">Valor equivalente API: lo que costaría por API. Con el plan Max no es un cobro real.</p>
    </div>
  );
}

/* ------------------------------------------------------------------ las dos ventanas */

function PlanHero({ status, now }: { status: PlanStatus; now: number }) {
  const anyOpen = windowOpen(status.session) || windowOpen(status.weekly);
  return (
    <div className="flex flex-col gap-3 row-in">
      <div className="mx-hero">
        <WindowBlock kind="session" w={status.session} now={now} status={status} />
        <WindowBlock kind="weekly" w={status.weekly} now={now} status={status} />
      </div>
      {anyOpen ? (
        <p className="ui-hint mx-legend">
          <i className="mx-legend-mark" aria-hidden />
          Tiempo que ya pasó de la ventana. Si la barra pasa la marca, a ese ritmo llegas al tope antes del reinicio.
        </p>
      ) : null}
    </div>
  );
}

function SourceChip({ source }: { source: PlanWindow['source'] }) {
  if (!source) return null;
  return source === 'oficial' ? (
    <span className="ui-chip ui-chip--ok" title="Lectura oficial de Claude Code, sin consumo después">
      Oficial
    </span>
  ) : (
    <span className="ui-chip ui-chip--muted" title="Lectura oficial más tu consumo local desde entonces">
      Estimado
    </span>
  );
}

function WindowBlock({ kind, w, now, status }: { kind: PlanKind; w: PlanWindow; now: number; status: PlanStatus }) {
  const name = PLAN_LABEL[kind];
  if (!windowOpen(w)) {
    return (
      <section className="mx-block" aria-label={name}>
        <header className="mx-block-head">
          <h4 className="ui-section-title">{name}</h4>
        </header>
        <div className="ui-stat ui-stat--hero">
          <span className="ui-stat-value mx-idle-value">{kind === 'session' ? 'Sin sesión abierta' : 'Sin uso'}</span>
        </div>
        <div className="track mx-track" aria-hidden>
          {Array.from({ length: TRACK_SEGMENTS }, (_, i) => (
            <span key={i} className="track-seg" />
          ))}
        </div>
        <p className="budget-status">
          {kind === 'session'
            ? 'La próxima empieza con tu siguiente mensaje a Claude y dura 5 horas.'
            : 'No hay consumo desde el último reinicio semanal.'}
        </p>
      </section>
    );
  }

  const tone = planTone(w.percent);
  const on = filledSegments(meterPct(w.percent) / 100, TRACK_SEGMENTS);
  const elapsed = elapsedRatio(w, now);
  const resetAt = atWhen(w.resetsAt, now);
  const leftMs = w.resetsAt ? Date.parse(w.resetsAt) - now : null;
  const hit = atWhen(w.hitsLimitAt, now);
  const pct = formatPlanPercent(w.percent, w.source);
  const burn = kind === 'session' && status.burnPerHourUsd > 0 ? status.burnPerHourUsd : null;
  const label = [
    `${name}: ${w.percent === null ? 'sin porcentaje' : pct}`,
    elapsed !== null ? `pasó el ${Math.round(elapsed * 100)} % del tiempo` : null,
    resetAt ? `se reinicia ${resetAt}` : null,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <section className={`mx-block is-${tone}`} aria-label={name}>
      <header className="mx-block-head">
        <h4 className="ui-section-title">{name}</h4>
        <SourceChip source={w.source} />
      </header>
      <div className={`ui-stat ui-stat--hero ${STAT_TONE[tone]}`}>
        <span className="ui-stat-value">{w.percent === null ? '—' : pct}</span>
      </div>
      <div className="track mx-track" style={{ '--tone': TONE_COLOR[tone] } as CSSProperties} role="img" aria-label={label}>
        {Array.from({ length: TRACK_SEGMENTS }, (_, i) => (
          <span key={i} className={`track-seg ${i < on ? 'is-on' : ''}`} />
        ))}
        {elapsed !== null ? (
          <span
            className="mx-elapsed"
            style={{ left: `${elapsed * 100}%` }}
            title={`Pasó el ${Math.round(elapsed * 100)} % del tiempo de la ventana`}
          />
        ) : null}
      </div>
      <p className="budget-status">
        {w.percent === null ? 'Aún sin porcentaje: falta una lectura oficial. Abre /usage en Claude Code. ' : null}
        {resetAt ? (
          <>
            Se reinicia {resetAt}
            {leftMs !== null && leftMs > 0 ? <span className="ui-muted"> · en {formatCountdown(leftMs)}</span> : null}
          </>
        ) : (
          'Todavía no se sabe cuándo se reinicia.'
        )}
      </p>
      {hit ? <p className="budget-status is-over">A este ritmo llega al tope {hit}, antes del reinicio.</p> : null}
      <div className="ui-stats mx-facts">
        <div className="ui-stat">
          <span className="ui-stat-label">Consumo</span>
          <span className="ui-stat-value">{formatUsd(w.usedUsd)}</span>
          <span className="ui-stat-sub">valor equivalente API</span>
        </div>
        <div className="ui-stat">
          <span className="ui-stat-label">Tokens</span>
          <span className="ui-stat-value">{formatTokens(w.tokens)}</span>
        </div>
        {burn !== null ? (
          <div className="ui-stat">
            <span className="ui-stat-label">Última hora</span>
            <span className="ui-stat-value">{formatUsd(burn)}</span>
            {status.burnPercentPerHour !== null ? (
              <span className="ui-stat-sub">≈ {Math.round(status.burnPercentPerHour)} % de la sesión por hora</span>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ por modelo */

function ByModel({ status, now }: { status: PlanStatus; now: number }) {
  return (
    <section className="ui-section row-in" aria-label="Semana por modelo">
      <div className="ui-section-head">
        <h4 className="ui-section-title">Semana por modelo</h4>
        {/* este dato solo sale de la lectura oficial (no se estima): se dice de cuando es para que no pase por actual */}
        <span className="ui-muted">
          {status.official
            ? `límites aparte, según la lectura de Claude Code ${atWhen(status.official.fetchedAt, now)}`
            : 'límites aparte que Claude Code informa'}
        </span>
      </div>
      <ul className="ui-rows">
        {status.weeklyByModel.map((m) => {
          const tone = planTone(m.percent);
          const reset = shortWhen(m.resetsAt, now);
          return (
            <li key={m.model} className={`ui-row mx-model-row is-${tone}`}>
              <span className="mx-model-name">{m.model}</span>
              <span className={`budget-mini ${tone === 'ok' ? '' : `is-${tone}`}`} aria-hidden>
                <span className="budget-mini-fill" style={{ width: `${meterPct(m.percent)}%` }} />
              </span>
              <span className="num mx-model-pct">{formatPlanPercent(m.percent, 'oficial')}</span>
              <span className="ui-muted">{reset ? `reinicia ${reset}` : ''}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ semana por dia */

function WeekDays({ data, weekly, now }: { data: PlanResponse; weekly: PlanWindow | null; now: number }) {
  const days = planWeekDays(data.week, weekly, now);
  const totalUsd = data.week.reduce((s, d) => s + d.usedUsd, 0);
  const max = days.reduce((m, d) => Math.max(m, d.usedUsd), 0) || 1;
  const [hover, setHover] = useState<string | null>(null);
  const focus = days.find((d) => d.date === hover) ?? days.find((d) => d.today) ?? null;
  const pctText = (p: number | null) => (p === null ? null : `${Math.round(p)} %`);

  return (
    <section className="ui-section row-in" aria-label="Esta semana por día">
      <div className="ui-section-head">
        <span className="ui-section-title">
          Esta semana por día
          {focus && !focus.future ? (
            <span className="chart-focus num">
              {focus.today && hover === null ? 'hoy' : focus.label} · {formatUsd(focus.usedUsd)}
              {pctText(focus.percent) ? ` · ${pctText(focus.percent)}` : ''}
            </span>
          ) : null}
        </span>
        <span className="chart-legend">total {formatUsd(totalUsd)}</span>
      </div>
      {days.length === 0 ? (
        <p className="ui-hint">Sin consumo desde el último reinicio semanal.</p>
      ) : (
        <div
          className="mx-days"
          role="img"
          aria-label={`Consumo por día de esta semana: ${days
            .filter((d) => !d.future)
            .map((d) => `${d.label} ${formatUsd(d.usedUsd)}${pctText(d.percent) ? `, ${pctText(d.percent)}` : ''}`)
            .join('; ')}`}
          onMouseLeave={() => setHover(null)}
        >
          {days.map((d, i) => (
            <div
              key={d.date}
              className={`mx-day ${d.future ? 'is-future' : ''} ${d.today ? 'is-today' : ''} ${hover === d.date ? 'is-hover' : ''}`}
              onMouseEnter={() => setHover(d.date)}
              title={d.future ? `${d.label} · por venir` : `${d.label} · ${formatUsd(d.usedUsd)} · ${formatTokens(d.tokens)} tokens`}
            >
              <span className="mx-day-val num">{d.future ? '' : formatUsd(d.usedUsd).replace(',00', '')}</span>
              <span className="mx-day-pct num">{d.future ? '' : (pctText(d.percent) ?? '')}</span>
              <span className="mx-day-col">
                <i
                  style={{
                    height: d.future || d.usedUsd <= 0 ? undefined : `max(3px, ${(d.usedUsd / max) * 100}%)`,
                    animationDelay: `${120 + i * 30}ms`,
                  }}
                />
              </span>
              <span className="mx-day-label">{d.label}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ sesiones recientes */

function RecentSessions({ data, now }: { data: PlanResponse; now: number }) {
  const [all, setAll] = useState(false);
  const rows = all ? data.sessions : data.sessions.slice(0, SESSIONS_SHOWN);
  return (
    <section className="ui-section row-in" aria-label="Sesiones de 5 h recientes">
      <div className="ui-section-head">
        <h4 className="ui-section-title">Sesiones de 5 h recientes</h4>
        <span className="ui-muted">últimos 7 días</span>
      </div>
      {data.sessions.length === 0 ? (
        <p className="ui-hint">Sin sesiones en los últimos 7 días.</p>
      ) : (
        <div className="ui-rows" role="table" aria-label="Sesiones de 5 h recientes">
          <div className="ui-row ui-row--head mx-sess-row" role="row">
            <span role="columnheader">Ventana</span>
            <span role="columnheader">Uso</span>
            <span role="columnheader" className="cell-num">
              Consumo
            </span>
            <span role="columnheader" className="cell-num">
              Tokens
            </span>
          </div>
          {rows.map((s) => {
            const tone = planTone(s.percent);
            return (
              <div key={s.startsAt} role="row" className={`ui-row mx-sess-row ${s.current ? 'is-current' : ''}`}>
                <span role="cell" className="mx-sess-when">
                  <span className="num">{sessionRange(s.startsAt, s.endsAt, now)}</span>
                  {s.current ? <span className="ui-chip ui-chip--info">En curso</span> : null}
                </span>
                <span role="cell" className={`mx-sess-pct is-${tone}`}>
                  <span className={`budget-mini ${tone === 'ok' ? '' : `is-${tone}`}`} aria-hidden>
                    <span className="budget-mini-fill" style={{ width: `${meterPct(s.percent)}%` }} />
                  </span>
                  <span className="num">{s.percent === null ? '—' : `${Math.round(s.percent)} %`}</span>
                </span>
                <span role="cell" className="cell-num">
                  {formatUsd(s.usedUsd)}
                </span>
                <span role="cell" className="cell-num">
                  {formatTokens(s.tokens)}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {data.sessions.length > SESSIONS_SHOWN ? (
        <button type="button" className="btn btn--sm mx-more" onClick={() => setAll((v) => !v)}>
          {all ? 'Ver menos' : `Ver las ${data.sessions.length}`}
        </button>
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ como se calcula */

function HowItWorks({ status, data, now }: { status: PlanStatus | null; data: PlanResponse | undefined; now: number }) {
  const official = status?.official ?? null;
  const calibrated = status?.calibrated ?? false;
  const cal = data?.calibration ?? null;
  const at = official ? atWhen(official.fetchedAt, now) : null;
  return (
    <section className="ui-section row-in" aria-label="Cómo se calcula">
      <h4 className="ui-section-title">Cómo se calcula</h4>
      <p className="ui-hint mx-note">
        {at
          ? `El porcentaje oficial es el que Claude Code guardó ${at}. `
          : 'Claude Code todavía no guardó ninguna lectura oficial. '}
        Entre lecturas Colmena lo estima con tu consumo local. Para refrescarlo, abre /usage en Claude Code.
      </p>
      {!calibrated ? (
        <p className="ui-hint mx-note is-warn">
          Colmena aún no puede estimar: necesita al menos una lectura oficial. Mientras, solo muestra la de Claude Code.
        </p>
      ) : null}
      {cal && (cal.sessionUsdPerPercent !== null || cal.weeklyUsdPerPercent !== null) ? (
        <p className="ui-hint">
          Según tus lecturas ({cal.samples}), 1 % de la sesión equivale a ~{formatUsd(cal.sessionUsdPerPercent)}
          {cal.weeklyUsdPerPercent !== null ? ` y 1 % de la semana a ~${formatUsd(cal.weeklyUsdPerPercent)}` : ''}.
        </p>
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ modo */

type ModeChoice = 'max' | 'tope' | 'auto';

const MODE_OPTIONS: readonly { value: ModeChoice; label: string }[] = [
  { value: 'max', label: 'Plan Max' },
  { value: 'tope', label: 'Tope mensual en USD' },
  { value: 'auto', label: 'Automático' },
];

function modeHint(choice: ModeChoice, data: PlanResponse | undefined): string {
  if (choice === 'max') return 'Mide la sesión de 5 horas y la semana de tu suscripción.';
  if (choice === 'tope') return 'Mide el gasto del mes contra un presupuesto en USD.';
  const now = data ? (data.mode === 'max' ? 'el plan Max' : 'el tope mensual') : null;
  return `Colmena lo deduce de tu cuenta de Claude Code${now ? `: ahora mide con ${now}` : ''}.`;
}

/** Selector de modo (PUT /api/settings/plan). Tambien lo muestra el presupuesto si el usuario fijo el tope */
export function PlanModeSection({ data }: { data: PlanResponse | undefined }) {
  const set = useSetPlanMode();
  const current: ModeChoice = !data ? 'max' : data.modeSource === 'auto' ? 'auto' : data.mode;
  const pending = set.isPending ? (set.variables === null ? 'auto' : (set.variables ?? current)) : null;
  const value = pending ?? current;
  return (
    <section className="ui-section row-in" aria-label="Cómo medir el gasto">
      <h4 className="ui-section-title">Cómo medir el gasto</h4>
      <div className="mx-mode">
        <PeriodPicker
          label="Cómo medir el gasto"
          options={MODE_OPTIONS}
          value={value}
          onChange={(v) => {
            if (v !== value && !set.isPending) set.mutate(v === 'auto' ? null : v);
          }}
        />
      </div>
      <p className="ui-hint">{modeHint(value, data)}</p>
      {set.isError ? (
        <span className="inline-error" role="alert">
          {describeApiError(set.error)}
        </span>
      ) : null}
    </section>
  );
}
