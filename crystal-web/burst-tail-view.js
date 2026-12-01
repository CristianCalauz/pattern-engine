import {
  formatBurstDelta,
  renderBurstRequestRows,
} from './burst-paired-view.js';
import { createPlaybackTimeline } from './playback-timeline.js';

export function createBurstTailInspector(panel) {
  const origin = panel.querySelector('#burst-paired-tail-origin');
  const context = panel.querySelector('#burst-paired-tail-context');
  const rows = panel.querySelector('#burst-paired-tail-rows');
  const change = panel.querySelector('output');
  const timelinePanel = panel.querySelector('#burst-paired-tail-timeline');
  const timelineTitle = timelinePanel.querySelector('summary');
  const timelineView = timelinePanel.querySelector(
    '#burst-paired-tail-timeline-view',
  );
  let pair;
  let interval;
  let traceGate;
  let timeline;

  function showTimeline(focus = false) {
    const request = pair?.p95[origin.value];
    if (!timelinePanel.open || !request) return;
    const gate = traceGate ?? origin.value;
    timelineTitle.textContent = gate === 'combined'
      ? 'Combined gate timeline'
      : 'Ordinary gate timeline';
    timeline ??= createPlaybackTimeline(timelineView);
    timeline.show(pair[gate], request.index, { inspect: true, focus });
  }

  function showRequest() {
    const request = pair.p95[origin.value];
    rows.closest('table').hidden = timelinePanel.hidden = !request;
    change.hidden = request?.timing.responseDelta == null;
    if (!request) {
      context.textContent = 'This gate has no completed p95 request.';
      timelinePanel.open = false;
      return;
    }
    const { index, slicePercent, scheduledMs, timing } = request;
    const height = slicePercent > 0 ? '+' + slicePercent : slicePercent;
    context.textContent = `${interval} ms · Pair ${pair.number} · Request ${
      index + 1
    } · ${height}% · Scheduled at ${scheduledMs} ms`;
    change.textContent = change.hidden
      ? ''
      : `Response change ${
        formatBurstDelta(timing.responseDelta)
      } ms (ordinary minus combined)`;
    renderBurstRequestRows(rows, timing, index, (gate) => {
      traceGate = gate;
      timelinePanel.open = true;
      showTimeline(true);
      timelinePanel.scrollIntoView({ block: 'start' });
    });
    showTimeline();
  }

  origin.addEventListener('change', showRequest);
  timelinePanel.addEventListener('toggle', () => showTimeline());

  return {
    show(nextPair, nextInterval) {
      pair = nextPair;
      interval = nextInterval;
      showRequest();
    },
    inspect(gate) {
      origin.value = gate;
      traceGate = gate;
      panel.open = true;
      showRequest();
      origin.focus({ preventScroll: true });
      panel.scrollIntoView({ block: 'start' });
    },
  };
}
