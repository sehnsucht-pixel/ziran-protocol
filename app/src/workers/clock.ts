// Timers that keep time while the tab is hidden (92B). Browsers slow a hidden page's own
// timers to about once a minute; a dedicated worker's timers aren't slowed that way, so the
// page asks this worker to wake it instead.
const timers = new Map<number, ReturnType<typeof setTimeout>>();

onmessage = (ev: MessageEvent) => {
  const m = ev.data as { id: number; ms?: number; cancel?: boolean };
  if (m.cancel) {
    clearTimeout(timers.get(m.id));
    timers.delete(m.id);
    return;
  }
  timers.set(m.id, setTimeout(() => {
    timers.delete(m.id);
    postMessage(m.id);
  }, Math.max(0, m.ms ?? 0)));
};
