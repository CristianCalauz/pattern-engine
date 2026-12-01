import { adaptiveBurstPolicy, isAdaptiveBatch } from './adaptive-growth.js';
import { downloadJson } from './download-json.js';
import {
  createPlaybackFrameTrace,
  playbackSliceFrame,
  validPlaybackFrameTrace,
} from './playback-frame-trace.js';
import { p95SlicePhases } from './slice-frame-metrics.js';
import {
  burstSlicePlan,
  growthSlicePlan,
  nearestRank,
  rankedSliceResponses,
  scriptedSlicePlan,
} from './slice-playback.js';

export const captureWindowMs = 6000;
export const captureStartStep = 96;
export const captureFileLimit = 1024 * 1024;
export const captureSlicePlan = scriptedSlicePlan(captureWindowMs);
const captureFormat = 'pattern-engine-playback-capture';
const fixedSchemaVersion = 1;
const sliceSchemaVersion = 2;
const sliceSubmissionSchemaVersion = 3;
const burstSchemaVersion = 4;
const frameTraceSchemaVersion = 5;
const gateTraceSchemaVersion = 6;
const captureBurstPlan = burstSlicePlan(captureWindowMs);
const captureGrowthPlan = growthSlicePlan();

export function isScriptedPlaybackCapture(report) {
  return report.schema_version === sliceSchemaVersion ||
    hasPlaybackSubmissionTimes(report);
}

export function hasPlaybackSubmissionTimes(report) {
  return report.schema_version === sliceSubmissionSchemaVersion ||
    report.schema_version === burstSchemaVersion ||
    hasPlaybackFrameTrace(report);
}

export function hasPlaybackFrameTrace(report) {
  return report.schema_version === frameTraceSchemaVersion ||
    hasPlaybackGateTrace(report);
}

export function hasPlaybackGateTrace(report) {
  return report.schema_version === gateTraceSchemaVersion;
}

export function hasPlaybackGpuTimestamps(report) {
  return hasPlaybackFrameTrace(report) &&
    report.frame_trace?.gpu_timestamps === true;
}

export function playbackSliceProtocol(report) {
  if (report.schema_version === burstSchemaVersion) return 'burst';
  if (hasPlaybackFrameTrace(report)) return report.slice_protocol;
  return isScriptedPlaybackCapture(report) ? 'steady' : 'fixed';
}

export function playbackSlicePlan(protocol) {
  if (protocol === 'burst') return captureBurstPlan;
  if (protocol === 'growth') return captureGrowthPlan;
  if (protocol === 'steady') return captureSlicePlan;
}

const chartLabels = {
  off: 'Off',
  interactive: 'Interactive',
  readback: 'Packed readback',
  resident: 'GPU-resident',
};

const seedLabels = {
  single: 'Single seed',
  near: 'Nearby pair',
  wide: 'Wide pair',
};
const viewLabels = {
  surface: 'Surface',
  cutaway: 'Cutaway',
  attachment: 'Attachment',
};
const growthBatches = [2, 4, 8];

function summarizeCapture({ workload, chart }, growth, charts) {
  const steps = growth.reduce((sum, batch) => sum + batch.steps, 0);
  const seconds = captureWindowMs / 1000;
  return {
    completed: {
      growth_steps: steps,
      growth_batches: growth.length,
      last_growth_step: workload.start_step + steps,
      chart_updates: charts.length,
    },
    rates: {
      growth_steps_per_second: steps / seconds,
      growth_batches_per_second: growth.length / seconds,
      chart_updates_per_second: chart.sample_interval_ms === null
        ? null
        : charts.length / seconds,
    },
  };
}

function summarizeSliceInputs(inputs, protocol) {
  const responses = rankedSliceResponses(inputs);
  const summary = {
    requested: inputs.length,
    completed: responses.length,
    median_ms: nearestRank(responses, 0.5)?.total ?? null,
    p95_ms: nearestRank(responses, 0.95)?.total ?? null,
  };
  if (protocol !== 'burst') return summary;
  const submitted =
    inputs.filter((input) => input.frame_submitted_ms !== null).length;
  const unsubmittedAtDeadline = Number(
    inputs.at(-1)?.frame_submitted_ms === null,
  );
  return {
    ...summary,
    planned: captureBurstPlan.length,
    submitted,
    superseded: inputs.length - submitted - unsubmittedAtDeadline,
    unsubmitted_at_deadline: unsubmittedAtDeadline,
    submitted_without_completion: submitted - responses.length,
  };
}

export function createPlaybackCapture(
  settings,
  startedAt,
  protocol = 'fixed',
  { traceFrames = false, gpuTimestamps = false } = {},
) {
  const slicePlan = playbackSlicePlan(protocol);
  const endsAt = startedAt + captureWindowMs;
  const growth = [];
  const charts = [];
  const slices = [];
  const traceGate = Boolean(
    adaptiveBurstPolicy(settings.growth_batch)?.gateOnFrameTime,
  );
  const trace = (traceFrames || protocol === 'growth') && slicePlan
    ? createPlaybackFrameTrace(
      startedAt,
      captureWindowMs,
      traceGate,
      gpuTimestamps,
    )
    : undefined;
  const inside = (at) => at >= startedAt && at < endsAt;
  return {
    startedAt,
    endsAt,
    slicePlan,
    trace,
    get nextSlice() {
      return slicePlan?.[slices.length];
    },
    growth(at, steps) {
      if (steps > 0 && inside(at)) {
        growth.push({ ready_ms: at - startedAt, steps });
      }
    },
    chart(at, step) {
      if (inside(at)) charts.push({ ready_ms: at - startedAt, step });
    },
    sliceInput(at) {
      const planned = slicePlan?.[slices.length];
      const elapsed = at - startedAt;
      if (
        !planned || !inside(at) || elapsed < planned.scheduled_ms
      ) {
        return;
      }
      const input = {
        ...planned,
        input_ms: elapsed,
        frame_submitted_ms: null,
        frame_ready_ms: null,
      };
      slices.push(input);
      return {
        submitted(submittedAt) {
          if (
            inside(submittedAt) && submittedAt >= at &&
            input.frame_submitted_ms === null
          ) {
            input.frame_submitted_ms = submittedAt - startedAt;
          }
        },
        complete(readyAt) {
          const elapsed = readyAt - startedAt;
          if (
            input.frame_submitted_ms !== null && inside(readyAt) &&
            elapsed >= input.frame_submitted_ms && input.frame_ready_ms === null
          ) {
            input.frame_ready_ms = elapsed;
          }
        },
      };
    },
    report(gpuDurations) {
      return {
        format: captureFormat,
        schema_version: trace
          ? (traceGate ? gateTraceSchemaVersion : frameTraceSchemaVersion)
          : protocol === 'burst'
          ? burstSchemaVersion
          : slicePlan
          ? sliceSubmissionSchemaVersion
          : fixedSchemaVersion,
        ...settings,
        ...((trace || protocol === 'burst') && { slice_protocol: protocol }),
        window_ms: captureWindowMs,
        ...summarizeCapture(settings, growth, charts),
        growth_batches: growth.slice(),
        chart_updates: charts.slice(),
        ...(slicePlan && {
          slice_inputs: slices.map((input) => ({ ...input })),
          slice_response: summarizeSliceInputs(slices, protocol),
        }),
        ...(trace && { frame_trace: trace.report(gpuDurations) }),
      };
    },
  };
}

const present = (value) => typeof value === 'string' && value.trim().length > 0;
const named = (labels, key) =>
  typeof key === 'string' && Object.hasOwn(labels, key);
const within = (value, min, max) =>
  Number.isFinite(value) && value >= min && value <= max;
const size = (value) =>
  Array.isArray(value) && value.length === 2 &&
  value.every((part) => Number.isSafeInteger(part) && part > 0);
const cameraKeys = ['yaw', 'pitch', 'distance'];

function validEvents(events, check) {
  return Array.isArray(events) &&
    events.every((event, i) =>
      Number.isFinite(event?.ready_ms) &&
      event.ready_ms >= 0 && event.ready_ms < captureWindowMs &&
      (!i || event.ready_ms >= events[i - 1].ready_ms) && check(event, i)
    );
}

function validSliceInputs(inputs, protocol, withSubmissionTimes) {
  const plan = playbackSlicePlan(protocol);
  const burst = protocol === 'burst';
  let last = -Infinity;
  return Array.isArray(inputs) && inputs.length <= plan.length &&
    inputs.every((input, index) => {
      const planned = plan[index];
      if (
        input?.slice_percent !== planned.slice_percent ||
        input.scheduled_ms !== planned.scheduled_ms ||
        (protocol === 'growth' &&
          input.sampled_chart !== planned.sampled_chart) ||
        !Number.isFinite(input.input_ms) ||
        input.input_ms < planned.scheduled_ms ||
        input.input_ms >= captureWindowMs ||
        input.input_ms < (inputs[index - 1]?.input_ms ?? 0)
      ) return false;
      const ready = input.frame_ready_ms;
      if (withSubmissionTimes) {
        const submitted = input.frame_submitted_ms;
        if (submitted === null) return ready === null;
        if (
          !Number.isFinite(submitted) ||
          submitted < Math.max(input.input_ms, last) ||
          submitted >= captureWindowMs ||
          (burst && submitted > (inputs[index + 1]?.input_ms ?? Infinity))
        ) return false;
        last = burst && ready === null ? Infinity : submitted;
      }
      if (ready === null) return true;
      if (
        !Number.isFinite(ready) ||
        ready < Math.max(input.input_ms, last) ||
        ready >= captureWindowMs
      ) return false;
      last = ready;
      return true;
    });
}

function validGrowthSliceFrames(report) {
  return report.slice_inputs.every((input, index, inputs) => {
    if (input.frame_submitted_ms === null) return index === inputs.length - 1;
    const frame = playbackSliceFrame(report, input)?.frame;
    return frame?.steps === report.growth_batch &&
      frame.sampled_chart === input.sampled_chart;
  });
}

export function parsePlaybackCaptureFile(text) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('Choose a valid JSON playback capture.');
  }
  return validatePlaybackCapture(file);
}

export function validatePlaybackCapture(file) {
  if (
    file?.format !== captureFormat ||
    (file.schema_version !== fixedSchemaVersion &&
      !isScriptedPlaybackCapture(file))
  ) {
    throw new Error(
      'Choose a Pattern Engine playback capture with schema version 1–6.',
    );
  }
  const { runtime, workload, view, chart } = file;
  const edge = workload?.grid_edge;
  if (
    file.window_ms !== captureWindowMs || !present(file.measured_at) ||
    !Number.isFinite(Date.parse(file.measured_at)) ||
    !present(runtime?.adapter) ||
    !present(runtime?.browser) || workload?.experiment !== 'halite' ||
    workload.start_step !== captureStartStep || !Number.isInteger(edge) ||
    !within(edge, 12, 160) ||
    !named(seedLabels, workload.seed_layout) ||
    !within(workload.initial_dissolved_level, 0, 0.9) ||
    !within(workload.rotation_degrees, 0, 45) ||
    !(isAdaptiveBatch(file.growth_batch) ||
      growthBatches.includes(file.growth_batch))
  ) {
    throw new Error(
      'The capture has invalid field, timing, or adapter settings.',
    );
  }
  const liveChart = chart?.renderer === 'readback' ||
    chart?.renderer === 'resident';
  const sliceLimit = view?.mode === 'attachment' ? 99 : 80;
  if (
    !named(viewLabels, view?.mode) || !size(view.viewport_px) ||
    !cameraKeys.every((key) => Number.isFinite(view.camera?.[key])) ||
    !(view.mode === 'surface'
      ? view.slice_percent === null
      : Number.isInteger(view.slice_percent) &&
        within(view.slice_percent, -sliceLimit, sliceLimit)) ||
    !named(chartLabels, chart?.renderer) ||
    typeof chart.transport !== 'boolean' ||
    (chart.renderer === 'off') !== (view.mode !== 'attachment') ||
    (chart.transport && chart.renderer !== 'interactive') ||
    !(liveChart
      ? [125, 250, 500].includes(chart.sample_interval_ms) &&
        size(chart.viewport_px)
      : chart.sample_interval_ms === null && chart.viewport_px === null)
  ) {
    throw new Error('The capture has invalid view or chart settings.');
  }
  const batches = isAdaptiveBatch(file.growth_batch)
    ? growthBatches
    : [file.growth_batch];
  const { growth_batches: growth, chart_updates: charts } = file;
  const allowsOneStep = adaptiveBurstPolicy(file.growth_batch)?.steps === 1;
  const validSteps = (steps) =>
    batches.includes(steps) || (allowsOneStep && steps === 1);
  if (
    !validEvents(growth, (event) => validSteps(event.steps)) ||
    !validEvents(
      charts,
      (event, i) =>
        liveChart && Number.isSafeInteger(event.step) &&
        event.step > (charts[i - 1]?.step ?? workload.start_step),
    )
  ) {
    throw new Error('The capture has invalid completion samples.');
  }
  const expected = summarizeCapture(file, growth, charts);
  if (isScriptedPlaybackCapture(file)) {
    const protocol = playbackSliceProtocol(file);
    if (
      view.mode === 'surface' ||
      !playbackSlicePlan(protocol) ||
      (protocol === 'growth' &&
        (chart.renderer !== 'resident' ||
          !growthBatches.includes(file.growth_batch))) ||
      (protocol === 'burst' && file.slice_protocol !== 'burst') ||
      !validSliceInputs(
        file.slice_inputs,
        protocol,
        hasPlaybackSubmissionTimes(file),
      )
    ) {
      throw new Error('The capture has invalid scripted slice samples.');
    }
    expected.slice_response = summarizeSliceInputs(file.slice_inputs, protocol);
  }
  const gatePolicy = hasPlaybackGateTrace(file)
    ? adaptiveBurstPolicy(file.growth_batch)
    : undefined;
  if (
    hasPlaybackFrameTrace(file) &&
    ((hasPlaybackGateTrace(file) && !gatePolicy?.gateOnFrameTime) ||
      !validPlaybackFrameTrace(file, validSteps, gatePolicy) ||
      (playbackSliceProtocol(file) === 'growth' &&
        !validGrowthSliceFrames(file)))
  ) {
    throw new Error(
      'The frame trace does not match the recorded playback samples.',
    );
  }
  if (
    Object.entries(expected).some(([group, values]) =>
      Object.entries(values).some(([key, value]) =>
        file[group]?.[key] !== value
      )
    )
  ) {
    throw new Error(
      'The reported metrics differ from the completion samples.',
    );
  }
  return file;
}

function captureDifferences(previous, latest, matchSliceProtocol = true) {
  const same = (keys, left, right) =>
    keys.every((key) => left[key] === right[key]);
  const sameSize = (left, right) =>
    left[0] === right[0] && left[1] === right[1];
  const left = previous.view;
  const right = latest.view;
  const firstChart = previous.chart.viewport_px;
  const secondChart = latest.chart.viewport_px;
  const fieldLabels = {
    experiment: 'experiment',
    grid_edge: 'grid size',
    start_step: 'starting step',
    seed_layout: 'seed layout',
    initial_dissolved_level: 'dissolved level',
    rotation_degrees: 'rotation',
  };
  const differences = Object.entries(fieldLabels)
    .filter(([key]) => previous.workload[key] !== latest.workload[key])
    .map(([, label]) => label);
  if (previous.window_ms !== latest.window_ms) {
    differences.push('recording duration');
  }
  if (
    matchSliceProtocol &&
    playbackSliceProtocol(previous) !== playbackSliceProtocol(latest)
  ) {
    differences.push('slice input protocol');
  }
  if (left.mode !== right.mode) differences.push('view mode');
  if (left.slice_percent !== right.slice_percent) {
    differences.push('slice height');
  }
  if (!same(cameraKeys, left.camera, right.camera)) differences.push('camera');
  if (!sameSize(left.viewport_px, right.viewport_px)) {
    differences.push('canvas size');
  }
  if (firstChart && secondChart && !sameSize(firstChart, secondChart)) {
    differences.push('chart size');
  }
  return differences;
}

export function playbackCapturesMatch(
  previous,
  latest,
  { matchSliceProtocol = true } = {},
) {
  return captureDifferences(previous, latest, matchSliceProtocol).length === 0;
}

const rate = (value) => value === null ? '—' : value.toFixed(1);
const milliseconds = (value) => value == null ? '—' : value.toFixed(1) + ' ms';
const signedMilliseconds = new Intl.NumberFormat('en', {
  signDisplay: 'exceptZero',
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function playbackCaptureColumns(reports, saved) {
  if (!saved) {
    return reports.map((report, index) => ({
      report,
      label: index < reports.length - 1 ? 'Previous' : 'Latest',
    }));
  }
  const latest = reports.at(-1);
  const local =
    reports.findLast((report) => playbackCapturesMatch(saved, report)) ??
      latest;
  const columns = [{ report: saved, label: 'Saved' }];
  if (local) {
    columns.push({
      report: local,
      label: local === latest ? 'Latest local' : 'Earlier local',
    });
  }
  return columns;
}

export function renderPlaybackCaptures(target, reports, saved, inspectP95) {
  const columns = playbackCaptureColumns(reports, saved);
  target.replaceChildren();
  if (!columns.length) return columns;
  const timings = columns.map(({ report }) => {
    if (!isScriptedPlaybackCapture(report)) return {};
    const phases = hasPlaybackSubmissionTimes(report)
      ? p95SlicePhases(report)
      : null;
    const response = phases ??
      nearestRank(rankedSliceResponses(report.slice_inputs), 0.95);
    return { phases, response };
  });
  const table = document.createElement('table');
  table.createCaption().append('Recorded playback');
  table.caption.className = 'sr-only';
  const heading = table.createTHead().insertRow();
  for (
    const label of [
      'Setting or rate',
      ...columns.map((column) => column.label),
    ]
  ) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = label;
    heading.append(cell);
  }
  const body = table.createTBody();
  const includesBurst = columns.some(({ report }) =>
    playbackSliceProtocol(report) === 'burst'
  );
  const metrics = [
    [
      'Adapter',
      (report) => report.runtime.adapter.replace(/ · BrowserWebGpu$/, ''),
    ],
    ['Grid', (report) => report.workload.grid_edge + '³'],
    [
      'Seed',
      ({ workload }) =>
        [
          seedLabels[workload.seed_layout],
          workload.initial_dissolved_level,
          workload.rotation_degrees + '°',
        ].join(' · '),
    ],
    ['View', ({ view }) =>
      viewLabels[view.mode] +
      (view.slice_percent === null ? '' : ' · ' + view.slice_percent + '%') +
      ' · ' + view.viewport_px.join('×')],
    [
      'Batch',
      (report) =>
        adaptiveBurstPolicy(report.growth_batch)?.label ??
          (report.growth_batch === 'adaptive'
            ? 'Adaptive'
            : report.growth_batch + ' steps'),
    ],
    ['Chart', ({ chart }) =>
      chartLabels[chart.renderer] +
      (chart.sample_interval_ms === null
        ? (chart.transport ? ' + flow' : '')
        : ' · ' + chart.sample_interval_ms + ' ms')],
    ['Steps/s', (report) => rate(report.rates.growth_steps_per_second)],
    ['Batches/s', (report) => rate(report.rates.growth_batches_per_second)],
    [
      'Chart updates/s',
      (report) => rate(report.rates.chart_updates_per_second),
    ],
  ];
  if (
    includesBurst ||
    columns.some(({ report }) => playbackSliceProtocol(report) === 'growth')
  ) {
    const labels = {
      fixed: 'Fixed view',
      steady: 'Steady',
      burst: 'Bursts',
      growth: 'Growth frames',
    };
    metrics.push([
      'Slice sequence',
      (report) => labels[playbackSliceProtocol(report)],
    ]);
  }
  if (columns.some(({ report }) => isScriptedPlaybackCapture(report))) {
    metrics.push(
      [
        'Slice inputs',
        (report) => {
          if (!isScriptedPlaybackCapture(report)) return 'Fixed view';
          const { completed, requested, planned } = report.slice_response;
          return `${completed} of ${requested} completed` +
            (planned > requested ? ` · ${planned} planned` : '');
        },
      ],
      ['Median slice response', (report) =>
        milliseconds(
          isScriptedPlaybackCapture(report)
            ? report.slice_response.median_ms
            : null,
        )],
      ['P95 slice response', (_, timing) => timing.response?.total, true],
    );
  }
  if (includesBurst) {
    metrics.push(
      [
        'Superseded inputs',
        (report) =>
          playbackSliceProtocol(report) === 'burst'
            ? String(report.slice_response.superseded)
            : '—',
      ],
      [
        'Unfinished at deadline',
        (report) =>
          playbackSliceProtocol(report) === 'burst'
            ? String(
              report.slice_response.unsubmitted_at_deadline +
                report.slice_response.submitted_without_completion,
            )
            : '—',
      ],
    );
  }
  if (timings.some(({ phases }) => phases)) {
    metrics.push(
      [
        'Input to submission at p95',
        (_, timing) => timing.phases?.beforeSubmission,
        true,
      ],
      [
        'Submission to completion at p95',
        (_, timing) => timing.phases?.afterSubmission,
        true,
      ],
    );
  }
  for (const [label, read, inspectable] of metrics) {
    const row = body.insertRow();
    const cell = document.createElement('th');
    cell.scope = 'row';
    cell.textContent = label;
    row.append(cell);
    for (const [index, column] of columns.entries()) {
      const cell = row.insertCell();
      const timing = timings[index];
      const value = read(column.report, timing);
      const text = inspectable ? milliseconds(value) : value;
      if (inspectable && value != null && inspectP95) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'playback-p95';
        button.textContent = text;
        button.setAttribute(
          'aria-label',
          'Inspect ' + text + ' ' + label.toLowerCase() +
            ' for ' + column.label.toLowerCase() + ' capture',
        );
        button.addEventListener(
          'click',
          () => inspectP95(column.report, timing.response.index),
        );
        cell.append(button);
      } else {
        cell.textContent = text;
      }
    }
  }
  const downloads = document.createElement('div');
  downloads.className = 'playback-capture-actions';
  for (const { report, label } of columns) {
    if (report === saved) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Download ' + label.toLowerCase() + ' JSON';
    button.addEventListener('click', () => {
      const time = report.measured_at.replaceAll(':', '-');
      downloadJson(
        'pattern-engine-playback-' + report.workload.grid_edge + '-' + time +
          '.json',
        report,
      );
    });
    downloads.append(button);
  }
  target.append(table);
  if (columns.length === 2) {
    const [previous, latest] = columns.map((column) => column.report);
    const note = target.appendChild(document.createElement('p'));
    const differences = captureDifferences(previous, latest);
    if (!differences.length) {
      const delta = latest.rates.growth_steps_per_second -
        previous.rates.growth_steps_per_second;
      note.textContent = 'Change in growth throughput ' +
        (delta > 0 ? '+' : '') + rate(delta) + ' steps/s';
      const [firstPhase, secondPhase] = timings.map(({ phases }) => phases);
      if (firstPhase && secondPhase) {
        const timing = document.createElement('p');
        const before = secondPhase.beforeSubmission -
          firstPhase.beforeSubmission;
        const after = secondPhase.afterSubmission - firstPhase.afterSubmission;
        timing.textContent = 'Change at p95 · input to submission ' +
          signedMilliseconds.format(before) +
          ' ms · submission to completion ' +
          signedMilliseconds.format(after) + ' ms';
        target.append(timing);
      }
    } else {
      note.textContent = 'The runs differ in ' +
        new Intl.ListFormat('en').format(differences) + '.';
    }
  }
  if (saved && !reports.length) {
    const note = document.createElement('p');
    note.textContent =
      'Record a local capture to compare with the saved results.';
    target.append(note);
  }
  if (downloads.childElementCount) target.append(downloads);
  return columns;
}
