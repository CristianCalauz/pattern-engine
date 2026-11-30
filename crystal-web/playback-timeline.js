const zoomContextMs = 200;
const minZoomMs = 500;

export function playbackTimelineRange(duration, input) {
  if (!input) return [0, duration];
  const latency = (input.frame_ready_ms ?? input.input_ms) - input.input_ms;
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

function inputLabel(input, index) {
  const ready = input.frame_ready_ms;
  const response = ready === null
    ? 'unfinished'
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
  const chartLane = element('div', 'capture-timeline-track');
  const ticks = element('div', 'capture-timeline-ticks');
  plot.append(
    element('span', 'capture-timeline-label', 'Slice inputs'),
    sliceLane,
    element('span', 'capture-timeline-label', 'Growth batches'),
    growthLane,
    element('span', 'capture-timeline-label', 'Chart updates'),
    chartLane,
    element('span', 'capture-timeline-label', 'Elapsed (s)'),
    ticks,
  );
  const caption = element('small', 'capture-timeline-caption');
  const summary = element('output', 'capture-timeline-summary');
  target.append(controls, plot, caption, summary);

  let report;
  let inputs = [];
  let visibleInputs = [];
  let shownRange;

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
    const range = input?.frame_ready_ms == null
      ? null
      : [Math.max(start, input.input_ms), Math.min(end, input.frame_ready_ms)];
    for (const lane of [sliceLane, growthLane, chartLane]) {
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
      const ready = sample.frame_ready_ms ?? sample.input_ms;
      if (sample.input_ms > end || ready < start) return;
      visibleInputs.push(index);
      const marker = element('span', 'capture-timeline-slice');
      const from = Math.max(start, sample.input_ms);
      const to = Math.min(end, ready);
      marker.style.left = pin(from);
      marker.style.width = width(from, to);
      marker.dataset.input = index;
      marker.toggleAttribute('data-selected', index === chosenIndex);
      marker.toggleAttribute('data-unfinished', sample.frame_ready_ms === null);
      marker.toggleAttribute('data-start-visible', found(sample.input_ms));
      marker.toggleAttribute(
        'data-end-visible',
        sample.frame_ready_ms !== null && found(ready),
      );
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
    caption.textContent =
      (inputs.length
        ? 'Bars span slice input to frame completion. Hollow dots mark unfinished inputs. '
        : '') + 'Taller growth ticks mark larger batches.';
    if (!input) {
      summary.textContent = report.schema_version === 2
        ? 'No slice inputs were recorded.'
        : 'This capture used a fixed view.';
      return;
    }
    const detail = playbackSliceDetails(report, input);
    const requested = 'Slice ' + sliceHeight(input.slice_percent) +
      ' requested at ' + milliseconds(input.input_ms) + '.';
    if (!detail) {
      summary.textContent = requested + ' No frame completion recorded.';
      return;
    }
    summary.textContent = [
      requested,
      'Frame completed at ' + milliseconds(input.frame_ready_ms) + ' after ' +
      milliseconds(detail.latency) + '.',
      'During the response, ' + count(detail.batches, 'growth batch') + ' (' +
      count(detail.steps, 'step') + ') and ' +
      count(detail.charts, 'chart update') + ' completed.',
    ].join(' ');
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
    show(capture) {
      if (report === capture) return;
      report = capture;
      inputs = capture.schema_version === 2 ? capture.slice_inputs : [];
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
      draw();
    },
  };
}
