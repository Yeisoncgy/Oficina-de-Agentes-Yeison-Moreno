import { describe, expect, it } from 'vitest';
import { CALM_GRID_LITE_MS, CALM_GRID_MS, calmTiming } from '@/lib/calma';

describe('animaciones continuas calmadas', () => {
  it('la duracion cae sobre la rejilla: todos los pasos de todas las animaciones coinciden', () => {
    for (const ms of [280, 800, 900, 1200, 1400, 1600, 1800, 2000, 6500]) {
      const t = calmTiming(ms);
      expect(t.duration % CALM_GRID_MS, `${ms}`).toBe(0);
      expect(t.duration / t.steps).toBe(CALM_GRID_MS);
      // se parece a la original: nunca se aleja mas de media rejilla (salvo las muy cortas)
      if (ms >= 2 * CALM_GRID_MS) expect(Math.abs(t.duration - ms)).toBeLessThanOrEqual(CALM_GRID_MS / 2);
    }
  });

  it('nunca menos de dos pasos (con uno no cambiaria nada)', () => {
    expect(calmTiming(50).steps).toBe(2);
    expect(calmTiming(280)).toEqual({ duration: 400, steps: 2 });
  });

  it('en la vista ligera un led que late (900 ms) queda en dos pasos: encendido y tenue', () => {
    expect(calmTiming(900, CALM_GRID_LITE_MS)).toEqual({ duration: 1000, steps: 2 });
    expect(calmTiming(1600, CALM_GRID_LITE_MS)).toEqual({ duration: 1500, steps: 3 });
  });

  it('como mucho 5 cuadros por segundo entre todas, y 2 en la vista ligera', () => {
    expect(1000 / CALM_GRID_MS).toBeLessThanOrEqual(5);
    expect(1000 / CALM_GRID_LITE_MS).toBeLessThanOrEqual(2);
  });
});
