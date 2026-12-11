import { useEffect, useState } from 'react';
import { serverNow } from '@/state/store';

/**
 * Reloj del servidor que avanza al cambiar el minuto (cuentas regresivas "reinicia en 2 h 13 min"): un
 * temporizador por minuto, nada por cuadro.
 */
export function useMinuteNow(active = true): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (!active) return undefined;
    let id: number | undefined;
    const tick = () => {
      const t = serverNow();
      setNow(t);
      id = window.setTimeout(tick, 60_000 - (t % 60_000) + 50);
    };
    tick();
    return () => window.clearTimeout(id);
  }, [active]);
  return now;
}

/**
 * Reloj que avanza cada `intervalMs`. 'server' corrige con el offset del snapshot (cronometros);
 * 'local' es la hora de esta maquina (reloj de la placa).
 */
export function useNow(intervalMs = 1_000, clock: 'server' | 'local' = 'server', active = true): number {
  const read = clock === 'server' ? serverNow : Date.now;
  const [now, setNow] = useState(read);
  useEffect(() => {
    if (!active) return;
    setNow(read());
    const id = window.setInterval(() => setNow(read()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs, active, read]);
  return now;
}
