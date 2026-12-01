import {
  hasPlaybackFrameTrace,
  hasPlaybackGateTrace,
  hasPlaybackGpuTimestamps,
  hasPlaybackSubmissionTimes,
  isScriptedPlaybackCapture,
  playbackSliceProtocol,
} from './playback-capture.js';
import {
  playbackGateDecisions,
  playbackSliceFrame,
  sliceFrameWait,
} from './playback-frame-trace.js';
import { burstSliceOutcome } from './slice-playback.js';

const zoomContextMs = 200;
const minZoomMs = 500;
const lastTime = (input) =>
  input.frame_ready_ms ?? input.frame_submitted_ms ?? input.input_ms;

export function playbackTimelineRange(duration, input) {
  if (!input) return [0, duration];
  const latency = lastTime(input) - input.input_ms;
  const span = Math.min(duration, Math.max(minZoomMs, latency + zoomContextMs));
  const start = Math.max(
    0,
    Math.min(input.input_ms - (span - latency) / 2, duration - span),
  );
  return [start, start + span];
}

export function playbackSliceDetails(report, input) {
  const { input_ms: start, frame_ready_ms: end } = input;
  if (end === null) return null;
  const within = ({ ready_ms }) => ready_ms > start && ready_ms <= end;
  const batches = report.growth_batches.filter(within);
  return {
    latency: end - start,
    batches: batches.length,
    steps: batches.reduce((sum, { steps }) => sum + steps, 0),
    charts: report.chart_updates.filter(within).length,
  };
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function picker(label, select) {
  const field = element('label', '', label);
  field.append(select);
  return field;
}

const percentage = (value) => value * 100 + '%';
const milliseconds = (value) => value.toFixed(1) + ' ms';
const sliceHeight = (value) => (value > 0 ? '+' : '') + value + '%';
const count = (value, name) => value + ' ' + name + (value === 1 ? '' : 's');
const evidenceLane = (frame) =>
  frame.sampled_chart ? 'Chart growth' : 'Ordinary growth';
const unfinishedMessages = {
  superseded: 'A newer slice request replaced this input before submission.',
  'awaiting submission': 'The recording ended before the frame was submitted.',
  'awaiting completion':
    'The recording ended before the submitted frame completed.',
};

function inputLabel(input, index) {
  const ready = input.frame_ready_ms;
  const response = ready === null
    ? input.outcome ?? 'unfinished'
    : milliseconds(ready - input.input_ms);
  return [index + 1, sliceHeight(input.slice_percent), response].join(' · ');
}

export function createPlaybackTimeline(target) {
  const inputPicker = element('select');
  const windowPicker = element('select');
  windowPicker.append(
    new Option('Full capture', 'full'),
    new Option('Around selected input', 'input'),
  );
  const controls = element('div', 'capture-timeline-controls');
  controls.append(
    picker('Slice input', inputPicker),
    picker('Time range', windowPicker),
  );

  const plot = element('div', 'capture-timeline-plot');
  plot.setAttribute('aria-hidden', 'true');
  const sliceLane = element(
    'div',
    'capture-timeline-track capture-timeline-inputs',
  );
  const growthLane = element('div', 'capture-timeline-track');
  const frameLabel = element(
    'span',
    'capture-timeline-label',
    'Chamber frames',
  );
  const frameLane = element('div', 'capture-timeline-track');
  const chartLane = element('div', 'capture-timeline-track');
  const ticks = element('div', 'capture-timeline-ticks');
  plot.append(
    element('span', 'capture-timeline-label', 'Slice inputs'),
    sliceLane,
    element('span', 'capture-timeline-label', 'Growth batches'),
    growthLane,
    frameLabel,
    frameLane,
    element('span', 'capture-timeline-label', 'Chart updates'),
    chartLane,
    element('span', 'capture-timeline-label', 'Elapsed (s)'),
    ticks,
  );
  const caption = element('small', 'capture-timeline-caption');
  const summary = element('output', 'capture-timeline-summary');
  const phases = element('output', 'capture-timeline-phases');
  const gpuSpan = element('output', 'capture-timeline-phases');
  gpuSpan.dataset.gpuSpan = '';
  const frameWait = element('output', 'capture-timeline-phases');
  frameWait.dataset.frameWait = '';
  const gateDecisions = element('details', 'capture-gate-decisions');
  const gateContent = element('div');
  gateDecisions.append(
    element('summary', '', 'Burst cap decisions'),
    gateContent,
  );
  target.append(
    controls,
    plot,
    caption,
    summary,
    phases,
    gpuSpan,
    frameWait,
    gateDecisions,
  );

  let report;
  let inputs = [];
  let visibleInputs = [];
  let shownRange;
  let hasSubmissionTimes = false;

  function showGateDecisions() {
    gateDecisions.hidden = !hasPlaybackGateTrace(report);
    if (gateDecisions.hidden) return;
    const caps = playbackGateDecisions(report.frame_trace);
    if (!caps.length) {
      gateContent.replaceChildren(
        element('p', '', 'No burst caps in this trace.'),
      );
      return;
    }
    const table = element('table');
    table.createCaption().textContent =
      'Age runs from the evidence callback to the capped frame’s start.';
    const headings = table.createTHead().insertRow();
    for (const text of ['Batch start', 'Evidence frame', 'Age']) {
      const heading = element('th', '', text);
      heading.scope = 'col';
      headings.append(heading);
    }
    const body = table.createTBody();
    for (const { frame, source } of caps) {
      const row = body.insertRow();
      row.insertCell().textContent = milliseconds(frame.start_ms);
      row.insertCell().textContent = evidenceLane(source) + ' · ' +
        milliseconds(source.ready_ms - source.start_ms) +
        ' to complete · ready at ' +
        milliseconds(source.ready_ms);
      row.insertCell().textContent = milliseconds(
        frame.start_ms - source.ready_ms,
      );
    }
    gateContent.replaceChildren(table);
  }

  function draw() {
    const chosenIndex = inputPicker.selectedIndex;
    const input = inputs[chosenIndex];
    shownRange = playbackTimelineRange(
      report.window_ms,
      windowPicker.value === 'input' ? input : undefined,
    );
    const [start, end] = shownRange;
    const span = end - start;
    const found = (time) => time >= start && time <= end;
    const pin = (time) => percentage((time - start) / span);
    const width = (from, to) => percentage((to - from) / span);
    const range = input &&
      [Math.max(start, input.input_ms), Math.min(end, lastTime(input))];
    const trace = hasPlaybackFrameTrace(report)
      ? report.frame_trace
      : undefined;
    const matchingFrame = trace && playbackSliceFrame(report, input)?.frame;
    const tracedGate = hasPlaybackGateTrace(report);
    frameLabel.hidden = frameLane.hidden = !trace;
    for (const lane of [sliceLane, growthLane, frameLane, chartLane]) {
      lane.replaceChildren();
      if (range && range[1] > range[0]) {
        const band = element('span', 'capture-timeline-band');
        band.style.left = pin(range[0]);
        band.style.width = width(...range);
        lane.append(band);
      }
    }
    visibleInputs = [];
    inputs.forEach((sample, index) => {
      const last = lastTime(sample);
      if (sample.input_ms > end || last < start) return;
      visibleInputs.push(index);
      const marker = element('span', 'capture-timeline-slice');
      const from = Math.max(start, sample.input_ms);
      const to = Math.min(end, last);
      marker.style.left = pin(from);
      marker.style.width = width(from, to);
      marker.dataset.input = index;
      marker.toggleAttribute('data-selected', index === chosenIndex);
      marker.toggleAttribute('data-unfinished', sample.frame_ready_ms === null);
      marker.toggleAttribute('data-start-visible', found(sample.input_ms));
      marker.toggleAttribute(
        'data-end-visible',
        sample.frame_ready_ms !== null && found(sample.frame_ready_ms),
      );
      if (sample.frame_submitted_ms !== null) {
        marker.dataset.timed = '';
        const submitted = sample.frame_submitted_ms;
        const split = to === from
          ? 0
          : (Math.max(from, Math.min(to, submitted)) - from) / (to - from);
        marker.style.setProperty('--submission', percentage(split));
        marker.append(element('span', 'capture-timeline-before'));
        if (sample.frame_ready_ms !== null) {
          marker.append(element('span', 'capture-timeline-after'));
        }
        if (found(submitted)) {
          marker.append(element('span', 'capture-timeline-submission'));
        }
      }
      marker.title = inputLabel(sample, index);
      sliceLane.append(marker);
    });
    for (const batch of report.growth_batches) {
      if (!found(batch.ready_ms)) continue;
      const mark = element('span', 'capture-timeline-batch');
      mark.style.left = pin(batch.ready_ms);
      mark.style.height = (batch.steps * 2 + 3) + 'px';
      mark.title = batch.steps + ' steps completed at ' +
        milliseconds(batch.ready_ms);
      growthLane.append(mark);
    }
    for (const [index, frame] of (trace?.frames ?? []).entries()) {
      const submitted = frame.submitted_ms ?? report.window_ms;
      const ready = frame.ready_ms ?? report.window_ms;
      if (frame.start_ms > end || ready < start) continue;
      const from = Math.max(start, frame.start_ms);
      const to = Math.min(end, ready);
      const mark = element('span', 'capture-timeline-frame');
      mark.style.left = pin(from);
      mark.style.width = width(from, to);
      mark.style.setProperty(
        '--preparing',
        percentage(
          to === from
            ? 0
            : (Math.min(to, Math.max(from, submitted)) - from) / (to - from),
        ),
      );
      mark.toggleAttribute('data-unfinished', frame.ready_ms === null);
      mark.toggleAttribute('data-slice-frame', frame === matchingFrame);
      mark.title = `Frame ${index + 1} · ` +
        (frame.steps ? count(frame.steps, 'step') : 'Redraw') +
        (frame.sampled_chart ? ' with chart' : '') + ' · Start ' +
        milliseconds(frame.start_ms) +
        ' · Submitted ' +
        (frame.submitted_ms === null ? '—' : milliseconds(frame.submitted_ms)) +
        ' · Ready ' +
        (frame.ready_ms === null ? '—' : milliseconds(frame.ready_ms));
      if (tracedGate && Number.isInteger(frame.gate_source)) {
        const source = trace.frames[frame.gate_source];
        mark.dataset.capped = '';
        mark.title += ' · Capped by ' + evidenceLane(source).toLowerCase() +
          ' ready at ' + milliseconds(source.ready_ms);
      }
      frameLane.append(mark);
    }
    for (const update of report.chart_updates) {
      if (!found(update.ready_ms)) continue;
      const mark = element('span', 'capture-timeline-chart');
      mark.style.left = pin(update.ready_ms);
      mark.title = 'Chart at step ' + update.step + ', completed at ' +
        milliseconds(update.ready_ms);
      chartLane.append(mark);
    }
    const digits = windowPicker.value === 'input' && input ? 2 : 1;
    ticks.replaceChildren(
      ...Array.from(
        { length: 5 },
        (_, i) =>
          element('span', '', ((start + span * i / 4) / 1000).toFixed(digits)),
      ),
    );
    const sliceLegend = hasSubmissionTimes
      ? 'Dashed up to submission, solid through completion. '
      : 'Bars span slice input to frame completion. ';
    caption.textContent =
      (inputs.length
        ? sliceLegend + 'Hollow dots mark unfinished inputs. '
        : '') +
      'Taller growth ticks mark larger batches.' +
      (trace
        ? ' Chamber frames show preparation in amber and submitted work in mint. Dashed outlines mark frames pending at the deadline.'
        : '') +
      (tracedGate ? ' Violet marks capped growth.' : '') +
      (matchingFrame ? ' White marks the selected request’s frame.' : '');
    const submitted = input?.frame_submitted_ms;
    phases.hidden = submitted == null;
    if (submitted != null) {
      const after = input.frame_ready_ms === null
        ? '—'
        : milliseconds(input.frame_ready_ms - submitted);
      phases.textContent = 'Input to submission ' +
        milliseconds(submitted - input.input_ms) +
        ' · Submission to completion ' + after;
    }
    gpuSpan.hidden = !hasPlaybackGpuTimestamps(report) || submitted == null;
    const duration = matchingFrame?.gpu_ms;
    gpuSpan.textContent = Number.isFinite(duration)
      ? `GPU pass span ${duration.toFixed(3)} ms`
      : 'GPU pass span —';
    const waiting = trace && sliceFrameWait(report, input);
    frameWait.hidden = !waiting;
    frameWait.textContent = waiting
      ? 'Before submission · Preparing frames ' +
        milliseconds(waiting.preparing) +
        ' · Awaiting prior frame callbacks ' + milliseconds(waiting.submitted) +
        ' · Between frames ' + milliseconds(waiting.betweenFrames) +
        ' · ' + count(waiting.animationCallbacks, 'animation callback')
      : '';
    if (!input) {
      summary.textContent = isScriptedPlaybackCapture(report)
        ? 'No slice inputs were recorded.'
        : 'This capture used a fixed view.';
      return;
    }
    const detail = playbackSliceDetails(report, input);
    const requested = 'Slice ' + sliceHeight(input.slice_percent) +
      ' requested at ' + milliseconds(input.input_ms) + '.';
    const submission = submitted == null
      ? ''
      : 'Frame submitted at ' + milliseconds(submitted) + '.';
    if (!detail) {
      summary.textContent = [
        requested,
        submission,
        unfinishedMessages[input.outcome] ?? 'No frame completion recorded.',
      ].filter(Boolean).join(' ');
      return;
    }
    summary.textContent = [
      requested,
      submission,
      'Frame completed at ' + milliseconds(input.frame_ready_ms) + ' after ' +
      milliseconds(detail.latency) + '.',
      'During the response, ' + count(detail.batches, 'growth batch') + ' (' +
      count(detail.steps, 'step') + ') and ' +
      count(detail.charts, 'chart update') + ' completed.',
    ].filter(Boolean).join(' ');
  }

  inputPicker.addEventListener('change', draw);
  windowPicker.addEventListener('change', draw);
  sliceLane.addEventListener('click', (event) => {
    if (!visibleInputs.length) return;
    const picked = event.target.closest('[data-input]');
    const box = sliceLane.getBoundingClientRect();
    const [start, end] = shownRange;
    const clicked = start +
      (end - start) * (event.clientX - box.left) / box.width;
    const closest = visibleInputs.reduce((a, b) =>
      Math.abs(inputs[a].input_ms - clicked) <=
          Math.abs(inputs[b].input_ms - clicked)
        ? a
        : b
    );
    inputPicker.selectedIndex = picked ? Number(picked.dataset.input) : closest;
    draw();
  });

  return {
    show(capture, inputIndex, { inspect = false, focus = inspect } = {}) {
      if (report === capture && !inspect) return;
      if (report !== capture) {
        report = capture;
        showGateDecisions();
        hasSubmissionTimes = hasPlaybackSubmissionTimes(capture);
        const burst = playbackSliceProtocol(capture) === 'burst';
        inputs = isScriptedPlaybackCapture(capture)
          ? capture.slice_inputs.map((input, index, list) => ({
            ...input,
            frame_submitted_ms: hasSubmissionTimes
              ? input.frame_submitted_ms
              : null,
            outcome: burst
              ? burstSliceOutcome(input, index, list.length)
              : undefined,
          }))
          : [];
        let longest = -Infinity;
        let selected = 0;
        inputPicker.replaceChildren(...inputs.map((input, index) => {
          if (
            input.frame_ready_ms !== null &&
            input.frame_ready_ms - input.input_ms > longest
          ) {
            longest = input.frame_ready_ms - input.input_ms;
            selected = index;
          }
          return new Option(inputLabel(input, index), index);
        }));
        inputPicker.selectedIndex = selected;
        controls.hidden = inputs.length === 0;
        sliceLane.toggleAttribute('data-interactive', inputs.length > 0);
      }
      if (inputs[inputIndex]) inputPicker.selectedIndex = inputIndex;
      if (inspect) windowPicker.value = 'input';
      draw();
      if (focus) inputPicker.focus({ preventScroll: true });
    },
  };
}
