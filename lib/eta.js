// tasm-nx-installer (2026-12-21; the user: "tambahkan perkiraan waktu serta progress bar yang detail di web installer"):
// the time left of a build, from lib/install.js's progress details ({ stage, done, total, steps }). The step on now
// gives its rate; each later step is that step's time scaled by their shares of the bar (lib/install.js sets them by
// the measured times). The first shaders go faster than the rest, so early on the measured rate is blended with the
// estimate made before the start (prior: seconds for the whole build), wholly measured from 20 % of the step on.
export function makeClock(prior = null) {
  return { stageStart: {}, left: null, leftAt: 0, prior };
}

// now: seconds; started: the build's start in seconds. Returns the seconds left, or null while unknown.
export function timeLeft(clock, now, started, detail) {
  const stage = detail?.stage;
  if (!stage) return clock.left;
  clock.stageStart[stage] ??= now;
  const order = Object.keys(detail.steps || {});
  const index = order.indexOf(stage);
  const f = detail.total ? detail.done / detail.total : 0;
  const spent = now - clock.stageStart[stage];
  if (index < 0 || f < 0.01 || spent < 10) {
    return clock.left === null ? null : Math.max(0, clock.left - (now - clock.leftAt));
  }
  const stageTotal = spent / f;
  const [from, to] = detail.steps[stage];
  let measured = stageTotal - spent;
  for (const later of order.slice(index + 1)) {
    const [a, b] = detail.steps[later];
    measured += stageTotal * (b - a) / (to - from);
  }
  let left = measured;
  if (clock.prior && index === 0) {
    const w = Math.min(1, f / 0.2);
    left = w * measured + (1 - w) * Math.max(measured, clock.prior - (now - started));
  }
  clock.left = clock.left === null ? left : 0.85 * Math.max(0, clock.left - (now - clock.leftAt)) + 0.15 * left;
  clock.leftAt = now;
  return clock.left;
}
