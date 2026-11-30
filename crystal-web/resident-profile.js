import { downloadJson } from './download-json.js';

const modes = [
  { id: 'readback', label: 'Packed readback' },
  { id: 'resident', label: 'GPU-resident' },
];
const warmups = 3;
const samples = 21;

function drawReadback(canvas, counts, flows) {
  const context = canvas.getContext('2d');
  const { width, height } = canvas;
  const rect = (x, y, w, h) => context.fillRect(x * width, y * height, w * width, h * height);
  context.fillStyle = '#111f19';
  rect(0, 0, 1, 1);
  for (const y of [0.12, 0.29, 0.46, 0.60, 0.77, 0.94]) {
    context.fillStyle = y === 0.77 ? '#687e70' : '#34463d';
    rect(0.045, y - 0.002, 0.94, 0.004);
  }
  // Normalization and plot bounds also live in profile_chart.wgsl.
  const countPeak = Math.max(1, ...counts);
  const flowPeak = Math.max(0, ...flows.map(Math.abs));
  const countSlot = 0.94 / counts.length;
  const flowSlot = 0.94 / flows.length;
  context.fillStyle = '#82d5a8';
  for (const [i, count] of counts.entries()) {
    const h = 0.34 * count / countPeak;
    rect(0.045 + (i + 0.09) * countSlot, 0.46 - h, 0.82 * countSlot, h);
  }
  for (const [i, flow] of flows.entries()) {
    if (!flow) continue;
    const h = 0.17 * Math.abs(flow) / Math.max(flowPeak, 1e-30);
    context.fillStyle = flow > 0 ? '#82d5a8' : '#eec18a';
    rect(0.045 + (i + 0.09) * flowSlot, flow > 0 ? 0.77 - h : 0.77, 0.82 * flowSlot, h);
  }
}

const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
const range = values => {
  const sorted = values.slice().sort((a, b) => a - b);
  return `${sorted[Math.floor(sorted.length / 2)].toFixed(2)} ms · ${sorted[0].toFixed(2)}–${sorted.at(-1).toFixed(2)}`;
};

export function createProfileChartView(viewport) {
  const canvases = {
    readback: viewport.querySelector('[data-profile-renderer="readback"]'),
    resident: viewport.querySelector('[data-profile-renderer="resident"]'),
  };
  return {
    gpuCanvas: canvases.resident,
    show(id) {
      for (const mode of modes) canvases[mode.id].hidden = id !== mode.id;
    },
    resize(size) {
      const ratio = Math.min(devicePixelRatio || 1, 2);
      const [width, height] = size ?? [
        Math.round(viewport.clientWidth * ratio),
        Math.round(viewport.clientHeight * ratio),
      ];
      if (width && height) {
        for (const canvas of Object.values(canvases)) {
          if (canvas.width !== width) canvas.width = width;
          if (canvas.height !== height) canvas.height = height;
        }
      }
      return [width, height];
    },
    draw(counts, flows) { drawReadback(canvases.readback, counts, flows); },
  };
}

export function createProfileChartComparison(root) {
  const el = id => root.querySelector('#' + id);
  const viewport = el('resident-chart-preview');
  const chart = createProfileChartView(viewport);
  const chooser = el('resident-chart-chooser');
  const captions = el('resident-chart-field');
  const message = el('resident-chart-status');
  const results = el('resident-chart-results');
  const download = el('resident-chart-download');
  let report;

  function show(id) {
    chart.show(id);
    for (const button of chooser.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.value === id));
    }
  }

  chooser.addEventListener('click', event => {
    const id = event.target.value;
    if (report && modes.some(mode => mode.id === id)) show(id);
  });
  download.addEventListener('click', () => {
    if (report) downloadJson(`pattern-engine-profile-chart-${report.grid_edge}-step-${report.step}.json`, report);
  });

  return {
    begin() {
      report = undefined;
      results.hidden = chooser.hidden = true;
      message.textContent = 'Measuring both charts…';
    },
    async compare(lab, step, [initialDissolvedLevel, rotationDegrees, seedLayout]) {
      viewport.hidden = false;
      show('readback');
      captions.textContent = `${lab.grid_edge()}³ halite · Step ${step}`;
      const [width, height] = chart.resize();
      if (!width || !height) throw new Error('Open the benchmark panel to compare the charts.');
      await lab.prepare_profile_chart(chart.gpuCanvas);
      const runs = { readback: [], resident: [] };
      for (let round = 0; round < warmups + samples; round++) {
        for (let offset = 0; offset < modes.length; offset++) {
          const { id } = modes[(round + offset) % modes.length];
          show(id);
          await nextFrame();
          if (!viewport.clientWidth) throw new Error('The benchmark panel closed during measurement.');
          const started = performance.now();
          lab.submit_profile_chart(width, height, id === 'resident');
          if (id === 'resident') await lab.wait_for_frame();
          else chart.draw(...await lab.read_paired_profiles());
          const ready = performance.now();
          const frame = await nextFrame();
          if (round >= warmups) {
            runs[id].push({ chart_ready_ms: ready - started, next_frame_ms: frame - started });
          }
        }
      }
      report = {
        format: 'pattern-engine-profile-chart-comparison',
        schema_version: 1,
        measured_at: new Date().toISOString(),
        adapter: lab.adapter(),
        grid_edge: lab.grid_edge(),
        step,
        initial_dissolved_level: initialDissolvedLevel,
        rotation_degrees: rotationDegrees,
        seed_layout: seedLayout,
        width,
        height,
        warmups_per_path: warmups,
        samples_per_path: samples,
        runs,
      };
      show('resident');
      for (const { id } of modes) {
        el(`resident-${id}-ready`).textContent = range(runs[id].map(run => run.chart_ready_ms));
        el(`resident-${id}-frame`).textContent = range(runs[id].map(run => run.next_frame_ms));
      }
      chooser.hidden = results.hidden = false;
      message.textContent = '21 measured updates per path.';
    },
    showError(error) {
      viewport.hidden = chooser.hidden = results.hidden = true;
      captions.textContent = '';
      message.textContent = `Chart comparison stopped. ${error}`;
    },
  };
}
