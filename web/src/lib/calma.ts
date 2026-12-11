// Animaciones que nunca paran (el led que late, el anillo de la barra, las ondas de un flujo en curso).
// Cada cuadro distinto de una de ellas obliga al navegador a recomponer la ventana entera, aunque mueva cuatro
// pixeles: una sola, suave, son 60 composiciones por segundo y en un portatil se lleva entre un quinto y la mitad
// de un nucleo con Colmena quieta. Aqui todas pasan a dar pocos pasos por segundo y a darlos a la vez (misma
// rejilla de tiempo), asi que entre todas piden como mucho 5 cuadros por segundo en la oficina y 2 en la vista
// ligera, que es la que se deja abierta todo el dia. Se siguen viendo vivas: un led que late, late.
// Las que terminan solas (entradas de paneles, avisos) no se tocan. `?suave=1` en la direccion lo apaga.

/** separacion entre pasos (ms): todas las animaciones continuas cambian solo en multiplos de este tiempo */
export const CALM_GRID_MS = 200;
/** la de la vista ligera: un led pasa de encendido a tenue dos veces por segundo, sin pasos intermedios */
export const CALM_GRID_LITE_MS = 500;

/** animaciones continuas que se quedan suaves: solo se ven un momento, mientras algo carga */
const KEEP_SMOOTH = new Set(['spin']);

/**
 * Duracion y pasos de una animacion continua ya calmada: la duracion se redondea a la rejilla (asi sus pasos
 * caen siempre sobre ella) y nunca baja de dos pasos, que es lo minimo para que algo cambie.
 */
export function calmTiming(durationMs: number, gridMs: number = CALM_GRID_MS): { duration: number; steps: number } {
  const steps = Math.max(2, Math.round(durationMs / gridMs));
  return { duration: steps * gridMs, steps };
}

function calm(anim: Animation, gridMs: number): void {
  const effect = anim.effect;
  if (!(effect instanceof KeyframeEffect)) return;
  const timing = effect.getComputedTiming();
  const duration = Number(timing.duration);
  if (timing.iterations !== Infinity || !Number.isFinite(duration) || duration <= 0) return;
  if (KEEP_SMOOTH.has((anim as CSSAnimation).animationName)) return;
  const next = calmTiming(duration, gridMs);
  // jump-none: el primer y el ultimo paso son los extremos de la animacion (un led que late llega a 100 % y a 30 %)
  effect.updateTiming({ duration: next.duration, easing: `steps(${next.steps}, jump-none)` });
  void anim.ready
    .then(() => {
      const start = Number(anim.startTime);
      if (Number.isFinite(start)) anim.startTime = Math.floor(start / gridMs) * gridMs;
    })
    .catch(() => {
      // la animacion se cancelo antes de empezar
    });
}

/** Calma las animaciones continuas de la pagina, las de ahora y las que aparezcan. Devuelve como apagarlo. */
export function calmAmbientAnimations(gridMs: number = CALM_GRID_MS): () => void {
  if (typeof document === 'undefined' || typeof document.getAnimations !== 'function') return () => {};
  if (new URLSearchParams(window.location.search).get('suave') === '1') return () => {};
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return () => {};
  const seen = new WeakSet<Animation>();
  const sweep = () => {
    for (const anim of document.getAnimations()) {
      if (seen.has(anim) || !('animationName' in anim)) continue;
      seen.add(anim);
      calm(anim, gridMs);
    }
  };
  // el evento sale del elemento (tambien por sus ::before y ::after) y sube hasta el documento
  document.addEventListener('animationstart', sweep, true);
  sweep();
  return () => document.removeEventListener('animationstart', sweep, true);
}
