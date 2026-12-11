import type { FastifyInstance } from 'fastify';
import type { PlanMode, PlanResponse } from '@shared/contract';
import type { PlanWatch } from '../state/planWatch';

/** plan Max: estado, ventanas de 5 h de la semana y calibracion; el modo se puede fijar o dejar automatico */
export function registerPlanRoutes(app: FastifyInstance, deps: { plan: PlanWatch; changed: () => void }): void {
  const { plan, changed } = deps;

  app.get('/api/plan', async (): Promise<PlanResponse> => plan.response());

  app.put<{ Body: { mode?: unknown } }>('/api/settings/plan', async (req, reply) => {
    const mode = req.body?.mode;
    if (mode !== null && mode !== 'tope' && mode !== 'max') {
      return reply.code(400).send({ error: "mode debe ser 'tope', 'max' o null (automatico)" });
    }
    const res: { mode: PlanMode; source: 'auto' | 'custom' } = plan.setMode(mode);
    // cambia el snapshot (plan o budget), los avisos y los topes de las reglas
    changed();
    return res;
  });
}
