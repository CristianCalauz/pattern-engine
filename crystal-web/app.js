import { adaptiveBurstBatches, adaptiveBurstPolicy, createAdaptiveGrowth, frameGatedBurstBatch, isAdaptiveBatch, ordinaryFrameBurstBatch } from './adaptive-growth.js';
import { mountAttachmentBenchmark, mountPairedProfileBenchmark } from './attachment-benchmark.js';
import { attachmentLayer, createAttachmentPlot, layerHeight } from './attachment-profile.js';
import { batchReplayRuns, loadBatchReplay, renderBatchReplay } from './batch-replay.js';
import { renderBenchmarkComparison, renderPairedProfileComparison } from './benchmark-comparison.js';
import { benchmarkMode, compareBenchmarkFiles, createBenchmarkFile, parseBenchmarkFile, pathsForBenchmark } from './benchmark-file.js';
import { createScalingChart, renderPipelinePreparation, renderSplitValidation } from './benchmark-scaling.js';
import { burstComparisonFileLimit, burstComparisonFormat, createBurstComparisonFile, readBurstComparisonFile } from './burst-comparison-file.js';
import { burstPlaybackSetupMatches, compareBurstOrders } from './burst-paired-metrics.js';
import { chamberPlaybackModes } from './chamber-playback.js';
import { createBurstRequestComparison, renderBurstOrderRows, renderBurstPairRows } from './burst-paired-view.js';
import { downloadJson } from './download-json.js';
import { growthBoundaryEdges } from './growth-workgroups.js';
import { createProfilePlot } from './line-profile.js';
import { comparePairedProfileFiles, createPairedProfileFile, parsePairedProfileFile, selectPairedProfileReplay } from './paired-profile-file.js';
import { captureFileLimit, captureStartStep, captureWindowMs, createPlaybackCapture, hasPlaybackFrameTrace, hasPlaybackGpuTimestamps, playbackSlicePlan, playbackSliceProtocol, renderPlaybackCaptures, validatePlaybackCapture } from './playback-capture.js';
import { createPlaybackRates, playbackWindowMs } from './playback-rates.js';
import { createPlaybackTimeline } from './playback-timeline.js';
import { downloadProfile, parseProfile, profileErrors } from './profile-file.js';
import { createProfileChartComparison, createProfileChartView } from './resident-profile.js';
import { fitRenderBox, savedRenderSizes, sceneWidthLimit } from './render-sizing.js';
import { createTransportPlot } from './transport-profile.js';
import { measureXSlabWidths, renderXSlabTimings, xSlabReportName } from './x-slab-benchmark.js';

const el = id => document.getElementById(id);
const pageOptions = new URLSearchParams(location.search);
const walkthroughChamber = './?experiment=chamber&walkthrough=1';
const guidedChamber = pageOptions.get('experiment') === 'chamber' && pageOptions.get('walkthrough') === '1';
const view = el('view');
const canvas = el('scene');
const poster = el('poster');
const controls = el('controls');
const run = el('run');
const runSweep = el('run-sweep');
const runXSlab = el('run-x-slab');
const downloadXSlab = el('download-x-slab');
const xSlabStatus = el('x-slab-status');
const xSlabResults = el('x-slab-results');
const runProfileBenchmark = el('run-profile-benchmark');
const runResidentChart = el('run-resident-chart');
const residentChart = createProfileChartComparison(el('resident-chart'));
const downloadProfileBenchmark = el('download-live-profile-benchmark');
const loadPairedProfile = el('load-paired-profile');
const pairedProfileFile = el('paired-profile-file');
const pairedProfileFileStatus = el('paired-profile-file-status');
const pairedProfileComparison = el('paired-profile-comparison');
const restorePairedProfile = el('restore-paired-profile');
const clearPairedProfile = el('clear-paired-profile');
const cancelPairedRestore = el('cancel-paired-restore');
const profileReplayPanel = el('profile-replay');
const runProfileReplay = el('run-profile-replay');
const profileReplayStatus = el('profile-replay-status');
const compare = el('compare');
const compareShared = el('compare-shared');
const trialView = el('trial-view');
const differenceScale = el('difference-scale');
const probeReadout = el('probe-readout');
const attachmentTransport = el('attachment-transport');
const attachmentFaces = attachmentTransport.querySelectorAll('.attachment-faces > div');
const probeMarker = el('probe-marker');
const profileReadout = el('profile-readout');
const profileResult = el('profile-result');
const profilePlot = createProfilePlot(el('profile-chart'), el('profile-sample'), el('profile-reading'));
const replayButton = el('replay-profile');
const profileFile = el('profile-file');
const replayStatus = el('replay-status');
const sharedTrialStatus = el('shared-trials-status');
const play = el('play');
const viewerControls = el('viewer-controls');
const chamberPlayback = el('chamber-playback');
const chamberPlaybackStatus = el('chamber-playback-status');
for (const [id, { label }] of Object.entries(chamberPlaybackModes)) {
  chamberPlayback.add(new Option(label, id));
}
const chamberTiledOption = chamberPlayback.querySelector('[value="fast-tiled"]');
const growthBatch = el('growth-batch');
for (const batch of [...adaptiveBurstBatches, frameGatedBurstBatch, ordinaryFrameBurstBatch]) {
  el('burst-batch-options').append(new Option(adaptiveBurstPolicy(batch).label, batch));
}
const adaptiveGrowthStatus = el('adaptive-growth-status');
const burstPairPolicies = [
  { batch: frameGatedBurstBatch, label: 'combined gate' },
  { batch: ordinaryFrameBurstBatch, label: 'ordinary gate' },
];
const playbackMeter = el('playback-meter');
const playbackMeterState = el('playback-meter-state');
const playbackStepsRate = el('playback-steps-rate');
const playbackBatchesRate = el('playback-batches-rate');
const playbackChartsRate = el('playback-charts-rate');
const capturePanel = el('playback-capture');
const recordPlayback = el('record-playback');
const recordSlicePlayback = el('record-slice-playback');
const slicePlaybackSequence = el('slice-playback-sequence');
const tracePlaybackFrames = el('trace-playback-frames');
const measurePlaybackGpu = el('measure-playback-gpu');
const loadPlaybackCapture = el('load-playback-capture');
const applyPlaybackCapture = el('apply-playback-capture');
const comparePlaybackGates = el('compare-playback-gates');
const comparePlaybackOrders = el('compare-playback-orders');
const playbackResultOrder = el('playback-result-order');
const burstRequestComparison = createBurstRequestComparison(el('playback-request-comparison'), inspectPlaybackInput);
const clearPlaybackCapture = el('clear-playback-capture');
const playbackCaptureFile = el('playback-capture-file');
const captureFileStatus = el('playback-capture-file-status');
const matchPlaybackSizes = el('match-playback-sizes');
const playbackSizeStatus = el('playback-size-status');
const cancelPlayback = el('cancel-playback');
const captureProgress = el('playback-capture-progress');
const captureStatus = el('playback-capture-status');
const captureUi = { status: captureStatus, progress: captureProgress, cancel: cancelPlayback };
const batchReplayPanel = el('batch-replay');
const runBatchReplay = el('run-batch-replay');
const batchReplayUi = {
  status: el('batch-replay-status'),
  progress: el('batch-replay-progress'),
  cancel: el('cancel-batch-replay'),
};
const playbackTimelinePanel = el('playback-timeline');
const playbackTimelineChoice = el('playback-timeline-choice');
const liveGrid = el('live-grid');
const liveGridStatus = el('live-grid-status');
const salt = el('salt');
const haliteMinimumDissolved = salt.min;
const calciteLevel = el('calcite-level');
const fluoriteLevel = el('fluorite-level');
const berylLevel = el('beryl-level');
const channel = el('channel');
const rotation = el('rotation');
const mineral = el('mineral');
const layout = el('layout');
const slice = el('slice');
const attachment = el('attachment');
const attachmentSummary = el('attachment-summary');
const liveProfileRenderer = el('live-paired-renderer');
const liveProfileInterval = el('live-paired-interval');
const liveProfilePanel = el('live-paired-profile');
const liveProfilePreview = el('live-paired-preview');
const liveProfileChart = createProfileChartView(liveProfilePreview);
const liveProfileNotice = el('live-paired-status');
const liveProfileStep = el('live-paired-step');
const pinAttachment = el('pin-attachment');
const drawAttachmentProfile = createAttachmentPlot(el('attachment-chart'), selectAttachmentLayer);
const transportToggle = el('show-transport');
const transportChart = el('transport-chart');
const drawTransportProfile = createTransportPlot(transportChart);
mountAttachmentBenchmark(el('attachment-benchmark'), el('compare-attachment-reductions'));
mountPairedProfileBenchmark(el('paired-profile-benchmark'), el('compare-profile-passes'));
const grid = el('bench-size');
const benchmarkGridSet = el('bench-grid-set');
const startingField = el('bench-start');
const benchmarkDispatch = el('bench-dispatch');
const benchStatus = el('bench-status');
const downloadBenchmark = el('download-benchmark');
const loadBenchmark = el('load-benchmark');
const benchmarkFileInput = el('benchmark-file');
const benchmarkFileStatus = el('benchmark-file-status');
const benchmarkComparison = el('benchmark-comparison');
const clearBenchmark = el('clear-benchmark');
const format = new Intl.NumberFormat('en');
const amounts = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

const warmSteps = 64;
const restoreBatchSteps = 24;
const layouts = { halite: 'near', calcite: 'single', fluorite: 'single', beryl: 'single', mixed: 'mixed', 'halite-beryl': 'mixed', chamber: 'mixed' };
const benchmarkGridSets = {
  scaling: { edges: [33, 64, 96], sweepLabel: 'Run scaling sweep', chartTitle: 'Scaling by grid size' },
  boundary: { edges: growthBoundaryEdges, sweepLabel: 'Run boundary sweep', chartTitle: 'Timing at the tile boundary' },
};
const benchmarkEdges = [...new Set(Object.values(benchmarkGridSets).flatMap(({ edges }) => edges))].sort((a, b) => a - b);
const splitPreset = pageOptions.get('benchmark') === 'split';
const boundaryPreset = splitPreset || pageOptions.get('benchmark') === 'boundary';
const experimentPreset = pageOptions.get('experiment');
if (boundaryPreset) {
  benchmarkGridSet.value = 'boundary';
  startingField.value = 'grown';
}
if (splitPreset || (boundaryPreset && experimentPreset !== 'halite-beryl') || experimentPreset === 'chamber') {
  mineral.value = 'chamber';
  layout.value = layouts.chamber;
} else if (experimentPreset === 'beryl') {
  mineral.value = 'beryl';
  layout.value = layouts.beryl;
} else if (experimentPreset === 'halite-beryl') {
  mineral.value = 'halite-beryl';
  layout.value = layouts['halite-beryl'];
}
if (splitPreset) benchmarkDispatch.value = 'split';
const minerals = {
  halite: {
    name: 'Halite', formula: 'NaCl', habit: 'Three perpendicular pairs of faces make up the cubic seed. The lattice view shows alternating sodium and chloride ions.',
    title: 'Halite’s cubic habit', study: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC5994728/', studyLabel: 'Read the halite growth study',
    poster: './specimen.jpg', alt: 'Two halite crystals growing in one chamber',
    camera: { yaw: 0.42, pitch: 0.44, distance: 2.48 },
  },
  calcite: {
    name: 'Calcite', formula: 'CaCO₃', habit: 'Three pairs of tilted {104} faces meet at oblique angles. Their normals also set the directions where attachment is slowest.',
    title: 'Calcite’s rhombohedral habit', study: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC5638089/', studyLabel: 'Read the calcite growth study',
    poster: './calcite.jpg', alt: 'A simulated calcite crystal with oblique facets',
    camera: { yaw: 0.27, pitch: 0.49, distance: 1.94 },
  },
  fluorite: {
    name: 'Fluorite', formula: 'CaF₂', title: 'Fluorite’s octahedral habit',
    habit: 'Fluorite can grow with eight triangular {111} faces. Four pairs of opposing face normals slow attachment along those directions in the model.',
    study: 'https://www.sciencedirect.com/science/article/abs/pii/S0022024898011488', studyLabel: 'Read the fluorite growth study',
    poster: './fluorite.jpg', alt: 'A violet simulated fluorite crystal with triangular facets',
    camera: { yaw: 0.27, pitch: 0.39, distance: 2.09 },
  },
  beryl: {
    name: 'Beryl', formula: 'Be₃Al₂Si₆O₁₈', title: 'Beryl’s hexagonal prism',
    habit: 'Six prism walls surround the seed, and two flat end faces cap it. The end faces advance faster than the walls in this qualitative model.',
    study: 'https://pubs.usgs.gov/bul/1011/report.pdf#page=51', studyLabel: 'Read the USGS observations of beryl',
    poster: './beryl.jpg', alt: 'An elongated green beryl crystal grown from a hexagonal seed',
    camera: { yaw: 0.38, pitch: 0.34, distance: 2.05 },
  },
  mixed: {
    name: 'Halite + calcite', formula: 'NaCl · CaCO₃', title: 'Two habits, one chamber',
    habit: 'Each mineral attaches from its own dissolved inventory. Growing crystals reduce the space available for diffusion and share the remaining capacity for solid growth. The dissolved levels are dimensionless proxies for saturation.',
    study: 'https://pubs.usgs.gov/tm/06/a43/', studyLabel: 'Read about aqueous speciation and saturation',
    poster: './mixed.jpg', alt: 'Gold halite and blue calcite growing in a shared chamber',
    camera: { yaw: 0.28, pitch: 0.41, distance: 2.40 },
  },
  'halite-beryl': {
    name: 'Halite + beryl', formula: 'NaCl · Be₃Al₂Si₆O₁₈', title: 'A cube and a hexagonal prism',
    habit: 'Halite and beryl draw from separate dissolved supplies. The two crystals share the remaining space for transport and attachment in each voxel.',
    study: 'https://pubs.usgs.gov/bul/1011/report.pdf#page=51', studyLabel: 'Read the USGS observations of beryl',
    poster: './halite-beryl.jpg', alt: 'Gold halite and green beryl growing in a shared chamber',
    camera: { yaw: 0.22, pitch: 0.34, distance: 2.34 },
  },
  chamber: {
    name: 'Three-mineral chamber', formula: 'NaCl · CaCO₃ · CaF₂', title: 'Three habits, one chamber',
    habit: 'Halite, calcite, and fluorite each draw from a separate dissolved supply. Growth restricts both the liquid pathways and the space left for other crystals. The dissolved levels are dimensionless.',
    study: 'https://pubs.usgs.gov/tm/06/a43/', studyLabel: 'Read about aqueous speciation and saturation',
    poster: './chamber.jpg', alt: 'Gold halite, blue calcite, and violet fluorite growing together',
    camera: { yaw: 0.10, pitch: 0.56, distance: 2.58 },
  },
};
const threeMinerals = () => mineral.value === 'chamber';
const haliteBeryl = () => mineral.value === 'halite-beryl';
const sharedChamber = () => mineral.value === 'mixed' || haliteBeryl() || threeMinerals();
const sharedPhases = () => threeMinerals() ? ['halite', 'calcite', 'fluorite']
  : ['halite', haliteBeryl() ? 'beryl' : 'calcite'];
const viewingDifference = () => trialView.value === 'difference';
const samplingView = () => attachmentView ? 'attachment' : viewingDifference() ? 'difference' : undefined;
const samplingLine = () => viewingDifference() && lineTool;
const viewedTrial = () => {
  if (trialView.value === 'live') return undefined;
  return viewingDifference() ? 0 : Number(trialView.value);
};
const camera = { ...minerals[mineral.value].camera };
const cameraPitchLimit = 1.23;
const cameraMinDistance = 1.78;
const cameraMaxDistance = 5;
let calciteNormals;
let lab;
let appliedFieldSettings;
let completedProfileRun;
let savedProfileRun;
let archivedProfileReplay;
let savedFieldRestore;
let profileFileReadId = 0;
let trialGridEdge;
let haliteGridEdge;
let trialSteps;
let profileSampleCount;
let benchmarkProtocol;
let benchmarkSeedLevels;
let latestXSlab;
let savedBenchmark;
let trialSettings;
const startFromSeed = guidedChamber || mineral.value === 'beryl' || haliteBeryl();
let growing = !startFromSeed && !matchMedia('(prefers-reduced-motion: reduce)').matches;
let cut = false;
let attachmentView = false;
let attachmentProfile;
let attachmentChartMode = liveProfileRenderer.value;
let attachmentReference;
let stepCount = 0;
let warmStart = !startFromSeed;
let lastAdvance = -Infinity;
let chamberPlaybackMode = 'standard';
let tiledChamberReady = false;
let dirty = true;
let sliceChanged = false;
let adaptiveGrowth = createAdaptiveGrowth();
let playbackRates;
let nextPlaybackRefresh = 0;
let playbackCapture;
const playbackCaptures = [];
let savedPlaybackCapture;
let latestBurstComparison;
let archivedBatchReplay;
let localBatchReplay;
let playbackTimeline;
let recordedPlaybackChoices = [];
let playbackTimelineChoices = [];
let matchedRenderSizes;
let captureFileReadId = 0;
let visible = true;
let attachmentVisible = false;
let activity;
let reset = false;
let frameWork;
let attachmentWork;
let pointer;
let probeSelection;
let pendingProbe;
let lineTool = false;
let line = { pending: [] };
let sampleWork;
const benchmarkReports = new Map();

function status() {
  if (!lab) return;
  const trial = viewedTrial();
  const state = trial === undefined ? (growing ? 'Growing' : 'Paused') : trialView.selectedOptions[0].textContent;
  el('state').textContent = activity ?? state;
  el('dot').classList.toggle('live', growing && !activity && trial === undefined);
  play.textContent = growing ? 'Pause' : 'Play';
  play.setAttribute('aria-pressed', String(growing));
  el('step').value = format.format(trial === undefined ? stepCount : trialSteps);
  el('seed-count').textContent = trial > 0 || layout.value === 'single' ? '1 seed' : threeMinerals() ? '3 seeds' : '2 seeds';
}

function updateControls() {
  const busy = Boolean(activity) || Boolean(playbackCapture);
  const disabled = !lab || busy;
  controls.disabled = run.disabled = runSweep.disabled = grid.disabled = benchmarkGridSet.disabled = disabled;
  runXSlab.disabled = disabled;
  downloadXSlab.disabled = busy || !latestXSlab;
  const chamberSelected = mineral.value === 'chamber';
  viewerControls.disabled = disabled;
  viewerControls.hidden = !lab;
  const guidePlayback = el('walkthrough-playback');
  guidePlayback.href = lab ? (chamberSelected ? '#view' : `${walkthroughChamber}#view`) : './paired-profile-study.html#chamber-progression';
  guidePlayback.textContent = lab ? 'Try faster playback' : 'Browse captured growth';
  el('walkthrough-playback-hint').textContent = lab ? 'Use Chamber playback to switch modes and watch the steps/s meter.' : 'Follow the surface and cutaway from seeds to step 120.';
  el('chamber-playback-control').hidden = !lab || !chamberSelected;
  chamberPlayback.disabled = disabled || !chamberSelected || viewedTrial() !== undefined;
  chamberTiledOption.disabled = typeof lab?.prepare_chamber_frame_tiling !== 'function';
  playbackMeter.classList.toggle('chamber', chamberSelected);
  playbackChartsRate.parentElement.hidden = chamberSelected;
  const split = selectedBenchmarkMode() === 'split';
  el('bench-dispatch-control').hidden = !chamberSelected;
  benchmarkDispatch.disabled = disabled || !chamberSelected;
  el('bench-start-control').hidden = split;
  startingField.disabled = disabled || split;
  updateBenchmarkStudyLinks();
  el('bench-split-study').hidden = !split;
  const halite = mineral.value === 'halite';
  capturePanel.hidden = !halite;
  recordPlayback.disabled = disabled || !halite || viewedTrial() !== undefined;
  tracePlaybackFrames.disabled = slicePlaybackSequence.disabled = recordSlicePlayback.disabled = recordPlayback.disabled || !cut;
  loadPlaybackCapture.disabled = clearPlaybackCapture.disabled = busy || !halite;
  updateSavedPlaybackControls();
  runBatchReplay.disabled = disabled || !archivedBatchReplay;
  if (archivedBatchReplay) {
    for (const button of batchReplayPanel.querySelectorAll('.playback-p95')) button.disabled = busy;
  }
  transportToggle.disabled = Boolean(playbackCapture);
  el('live-grid-control').hidden = !halite;
  liveGrid.disabled = disabled || !halite;
  el('growth-batch-control').hidden = !halite;
  growthBatch.disabled = disabled || !halite;
  runProfileBenchmark.disabled = disabled || !halite;
  runResidentChart.disabled = disabled || !halite;
  liveProfileRenderer.disabled = liveProfileInterval.disabled = disabled || !halite;
  updateRestoreControls();
  el('live-profile-hint').textContent = !lab
    ? 'A WebGPU adapter is required to run this comparison.'
    : halite ? 'Measures the current halite field and pauses growth.' : 'Select Halite to measure the current field.';
  loadBenchmark.disabled = clearBenchmark.disabled = disabled;
  updateBenchmarkDownload();
  compare.disabled = disabled || layout.value === 'single';
  compareShared.disabled = disabled || !sharedChamber();
  replayButton.disabled = disabled;
  trialView.disabled = disabled || el('trial-view-control').hidden;
  play.disabled = viewedTrial() !== undefined;
  channel.disabled = viewedTrial() > 0;
  el('surface').disabled = viewingDifference();
  attachment.hidden = !lab || mineral.value !== 'halite';
  attachment.disabled = disabled || attachment.hidden;
  pinAttachment.disabled = disabled || !attachmentProfile?.latest;
  el('sample-point').disabled = el('sample-line').disabled = disabled;
  for (const button of document.querySelectorAll('.inspect-trial')) button.disabled = disabled;
}

function unavailable(error, message = 'Live WebGPU is unavailable on this device.') {
  lab = undefined;
  tiledChamberReady = false;
  chamberPlayback.value = chamberPlaybackMode = 'standard';
  chamberPlaybackStatus.hidden = true;
  finishPlaybackCapture(playbackCapture, 'Recording stopped. The graphics device disconnected.');
  resetPlaybackRates();
  playbackMeter.hidden = true;
  setMatchedRenderSizes(undefined);
  trialSettings = undefined;
  clearSampling();
  attachmentReference = undefined;
  resetAttachmentProfile();
  el('state').textContent = 'Simulation preview';
  el('view-help').hidden = el('view-progress').hidden = true;
  el('preview-playback-link').hidden = !threeMinerals();
  el('chamber-preview-caption').hidden = !guidedChamber || !threeMinerals();
  el('dot').classList.remove('live');
  canvas.hidden = true;
  if (!calciteNormals && mineral.value === 'calcite') {
    mineral.value = 'halite';
    layout.value = layouts.halite;
    updateMaterial();
  }
  poster.hidden = false;
  updateControls();
  el('legend').hidden = true;
  el('attachment-note').hidden = true;
  el('difference-legend').hidden = true;
  el('slice-tools').hidden = profileReadout.hidden = true;
  el('view-error').textContent = message;
  el('view-error').hidden = false;
  el('batch-replay-unavailable').hidden = false;
  el('adapter').textContent = 'A WebGPU adapter is required for the live benchmark.';
  xSlabStatus.textContent = 'A WebGPU adapter is required to run the X slab benchmark.';
  benchStatus.hidden = true;
  el('bench-scaling').hidden = true;
  benchmarkComparison.hidden = true;
  el('competition-status').textContent = 'A WebGPU adapter is required for the growth comparison.';
  sharedTrialStatus.textContent = 'A WebGPU adapter is required for the mineral trials.';
  if (error) console.info('Pattern Engine', error);
}

function sizeCanvas() {
  let size = matchedRenderSizes?.canvas;
  if (!size) {
    const ratio = Math.min(devicePixelRatio || 1, 1.4, sceneWidthLimit / Math.max(1, view.clientWidth));
    size = [
      Math.max(1, Math.round(view.clientWidth * ratio)),
      Math.max(1, Math.round(view.clientHeight * ratio)),
    ];
  }
  const [width, height] = size;
  if (width !== canvas.width || height !== canvas.height) {
    canvas.width = width;
    canvas.height = height;
    lab?.resize(width, height);
  }
}

function fitRenderTarget(container, size) {
  if (!size) {
    delete container.dataset.fixedRender;
    return;
  }
  const { left, top, width, height } = fitRenderBox([container.clientWidth, container.clientHeight], size);
  container.style.setProperty('--render-left', `${left}px`);
  container.style.setProperty('--render-top', `${top}px`);
  container.style.setProperty('--render-width', `${width}px`);
  container.style.setProperty('--render-height', `${height}px`);
  container.dataset.fixedRender = '';
}

function sizeLivePlaybackChart() {
  return liveProfileChart.resize(matchedRenderSizes?.chart ?? undefined);
}

function setMatchedRenderSizes(sizes) {
  const changed = matchedRenderSizes !== sizes;
  matchedRenderSizes = sizes;
  matchPlaybackSizes.checked = Boolean(sizes);
  playbackSizeStatus.textContent = sizes ? [
    `Canvas ${sizes.canvas.join('×')} px`, sizes.chart && `live chart ${sizes.chart.join('×')} px`,
  ].filter(Boolean).join(' · ') : '';
  if (!changed) return;
  fitRenderTarget(view, sizes?.canvas);
  fitRenderTarget(liveProfilePreview, sizes?.chart);
  resetPlaybackHistory();
  clearSampling();
  resetAttachmentProfile();
  dirty = true;
}

matchPlaybackSizes.addEventListener('change', () => {
  if (matchPlaybackSizes.disabled) return;
  if (!matchPlaybackSizes.checked) {
    setMatchedRenderSizes(undefined);
    return;
  }
  const sizes = savedRenderSizes(savedPlaybackCapture.report);
  if (sizes) {
    setMatchedRenderSizes(sizes);
  } else {
    matchPlaybackSizes.checked = false;
    playbackSizeStatus.textContent = 'The saved sizes exceed the lab’s render limits.';
  }
});

function experimentParameters() {
  return [Number(salt.value), Number(rotation.value), layout.value, mineral.value,
    Number((haliteBeryl() ? berylLevel : calciteLevel).value), Number(fluoriteLevel.value)];
}

function resetField(active) {
  const settings = experimentParameters();
  active.reset(...settings);
  startFreshField(active, settings);
}

function syncLiveGrid(active) {
  el('live-grid-edge').textContent = `${active.grid_edge()}³ volume`;
  haliteGridEdge = active.halite_grid_edge();
  const current = String(haliteGridEdge);
  for (const option of liveGrid.querySelectorAll('[data-recipe-grid]')) {
    if (option.value !== current) option.remove();
  }
  if (!Array.from(liveGrid.options).some(option => option.value === current)) {
    const option = new Option(`${current}³ · ${format.format(haliteGridEdge ** 3)} voxels`, current);
    option.dataset.recipeGrid = '';
    liveGrid.add(option);
  }
  liveGrid.value = current;
}

function startFreshField(active, settings) {
  appliedFieldSettings = settings;
  stepCount = 0;
  resetPlaybackHistory();
  syncLiveGrid(active);
  dirty = true;
  reset = false;
}

function resetPlaybackRates() {
  playbackRates = undefined;
  nextPlaybackRefresh = 0;
}

function resetPlaybackHistory() {
  resetPlaybackRates();
  adaptiveGrowth = createAdaptiveGrowth(growthBatch.value);
  adaptiveGrowthStatus.hidden = !isAdaptiveBatch(growthBatch.value);
  adaptiveGrowthStatus.textContent = 'Starts at 2 steps';
}

growthBatch.addEventListener('change', resetPlaybackHistory);
document.addEventListener('visibilitychange', () => {
  resetPlaybackRates();
  if (document.hidden) finishPlaybackCapture(playbackCapture, 'Recording stopped. Keep the lab tab visible.');
});

function restoreRecordedSlice(task) {
  if (task.startSlice !== undefined && slice.value !== task.startSlice) {
    slice.value = task.startSlice;
    changeSlice();
  }
}

function finishPlaybackCapture(task, message) {
  if (!task || task !== playbackCapture) return;
  clearTimeout(task.sliceTimer);
  task.timestampLab?.discard_frame_timestamps();
  playbackCapture = undefined;
  growing = false;
  const { status: notice, cancel, progress } = task.ui;
  const returnFocus = cancel === batchReplayUi.cancel && cancel === document.activeElement;
  notice.textContent = message;
  restoreRecordedSlice(task);
  if (task.comparison) {
    growthBatch.value = task.comparison.previousBatch;
    if (matchedRenderSizes !== task.comparison.previousSizes) setMatchedRenderSizes(task.comparison.previousSizes);
    else resetPlaybackHistory();
  }
  if (attachmentProfile && attachmentProfile.requestedStep !== stepCount) {
    attachmentProfile.nextAt = -Infinity;
  }
  resetPlaybackRates();
  cancel.hidden = progress.hidden = true;
  updateControls();
  if (returnFocus && !runBatchReplay.disabled) runBatchReplay.focus({ preventScroll: true });
  status();
}

function updateSavedPlaybackControls() {
  applyPlaybackCapture.disabled = !lab || loadPlaybackCapture.disabled || !savedPlaybackCapture;
  matchPlaybackSizes.disabled = applyPlaybackCapture.disabled;
  comparePlaybackOrders.disabled = comparePlaybackGates.disabled =
    applyPlaybackCapture.disabled || savedPlaybackCapture.report.view.mode === 'surface';
  measurePlaybackGpu.disabled = !lab?.frame_timestamps_supported?.() ||
    (recordSlicePlayback.disabled && comparePlaybackGates.disabled);
}

function showPlaybackCaptures() {
  applyPlaybackCapture.hidden = clearPlaybackCapture.hidden = !savedPlaybackCapture;
  el('apply-playback-help').hidden = !savedPlaybackCapture;
  el('playback-size-option').hidden = !savedPlaybackCapture;
  updateSavedPlaybackControls();
  recordedPlaybackChoices = renderPlaybackCaptures(el('playback-capture-results'), playbackCaptures, savedPlaybackCapture?.report, inspectPlaybackInput);
  updatePlaybackTimelineChoices();
}

function updatePlaybackTimelineChoices() {
  const selected = playbackTimeline && playbackTimelineChoices[playbackTimelineChoice.selectedIndex]?.report;
  const { combinedFirst, ordinaryFirst } = latestBurstComparison ?? {};
  playbackTimelineChoices = [...recordedPlaybackChoices];
  if (combinedFirst) {
    playbackTimelineChoices.push(
      { report: combinedFirst.combined, label: 'Run 1 · Combined' },
      { report: combinedFirst.ordinary, label: 'Run 2 · Ordinary' },
    );
  }
  if (ordinaryFirst) {
    playbackTimelineChoices.push(
      { report: ordinaryFirst.ordinary, label: 'Run 3 · Ordinary' },
      { report: ordinaryFirst.combined, label: 'Run 4 · Combined' },
    );
  }
  for (const [reports, source] of [[archivedBatchReplay, 'Archived'], [localBatchReplay, 'Replay']]) {
    reports?.forEach((report, index) => {
      playbackTimelineChoices.push({ report, label: `${source} · ${batchReplayRuns[index].label}` });
    });
  }
  playbackTimelinePanel.hidden = playbackTimelineChoices.length === 0;
  el('playback-timeline-controls').hidden = playbackTimelineChoices.length < 2;
  playbackTimelineChoice.replaceChildren(...playbackTimelineChoices.map(({ label }, index) => new Option(label, index)));
  const retained = playbackTimelineChoices.findIndex(({ report }) => report === selected);
  playbackTimelineChoice.selectedIndex = retained >= 0 ? retained : Math.max(0, recordedPlaybackChoices.length - 1);
  showPlaybackTimeline();
}

function selectedBurstPair() {
  if (playbackResultOrder.value === 'ordinary-first' && latestBurstComparison?.ordinaryFirst) {
    return latestBurstComparison.ordinaryFirst;
  }
  return latestBurstComparison?.combinedFirst;
}

function showSelectedBurstPair() {
  const pair = selectedBurstPair();
  if (!pair) return;
  renderBurstPairRows(el('playback-pair-rows'), pair, inspectPlaybackInput);
  burstRequestComparison.show(pair);
}

function showCompletedBurstComparison(comparison) {
  latestBurstComparison = comparison;
  const { workload, slice_response: response, chart } = comparison.combinedFirst.combined;
  const render = chart.sample_interval_ms === null ? '' : ` · ${chart.sample_interval_ms} ms chart`;
  el('playback-pair-settings').textContent = `${workload.grid_edge}³ halite · ${response.requested} inputs per run${render}`;
  el('playback-order-result').hidden = !comparison.ordinaryFirst;
  if (comparison.ordinaryFirst) renderBurstOrderRows(el('playback-order-rows'), comparison);
  else el('playback-order-rows').replaceChildren();
  playbackResultOrder.value = 'combined-first';
  updatePlaybackTimelineChoices();
  showSelectedBurstPair();
  el('playback-pair-result').hidden = false;
}

playbackResultOrder.addEventListener('change', showSelectedBurstPair);
el('download-playback-comparison').addEventListener('click', () => {
  if (latestBurstComparison) downloadJson('pattern-engine-burst-comparison.json', createBurstComparisonFile(latestBurstComparison));
});
for (const policy of ['combined', 'ordinary']) {
  el(`download-playback-pair-${policy}`).addEventListener('click', () => {
    if (!latestBurstComparison) return;
    const order = latestBurstComparison.ordinaryFirst ? `${playbackResultOrder.value}-` : '';
    downloadJson(`pattern-engine-playback-burst-pair-${order}${policy}.json`, selectedBurstPair()[policy]);
  });
}

function completePlaybackComparison(task, report) {
  const { reference, reports, runs, showResults } = task.comparison;
  if (report.growth_batch !== runs[reports.length].batch ||
      playbackSliceProtocol(report) !== task.sliceProtocol ||
      !burstPlaybackSetupMatches(reference, report, { matchSliceProtocol: false })) {
    finishPlaybackCapture(task, 'Comparison stopped. The playback settings changed.');
    return;
  }
  if (report.slice_response.requested !== task.window.slicePlan.length) {
    finishPlaybackCapture(task, 'Comparison stopped. The slice sequence did not finish.');
    return;
  }
  reports.push(report);
  if (reports.length < runs.length) {
    clearTimeout(task.sliceTimer);
    task.ready = false;
    task.window = undefined;
    task.pendingSlice = undefined;
    growing = false;
    restoreRecordedSlice(task);
    task.ui.progress.value = reports.length * captureWindowMs / 1000;
    preparePlaybackCapture(task);
    return;
  }
  try {
    const message = showResults(reports);
    finishPlaybackCapture(task, message + (task.timestampMissing ? ' GPU timestamps were unavailable in at least one run.' : ''));
  } catch (error) {
    finishPlaybackCapture(task, `Comparison stopped. ${error.message}`);
  }
}

function showPlaybackTimeline(inputIndex) {
  const report = playbackTimelineChoices[playbackTimelineChoice.selectedIndex]?.report;
  if (!playbackTimelinePanel.open || !report) return;
  playbackTimeline ??= createPlaybackTimeline(el('playback-timeline-view'));
  playbackTimeline.show(report, inputIndex, { inspect: inputIndex !== undefined });
}

function inspectPlaybackInput(report, inputIndex) {
  const choice = playbackTimelineChoices.findIndex((column) => column.report === report);
  if (choice < 0) return;
  playbackTimelineChoice.selectedIndex = choice;
  playbackTimelinePanel.open = true;
  showPlaybackTimeline(inputIndex);
  playbackTimelinePanel.scrollIntoView({ block: 'start' });
}

playbackTimelinePanel.addEventListener('toggle', () => showPlaybackTimeline());
playbackTimelineChoice.addEventListener('change', () => showPlaybackTimeline());

function scheduleSliceInput(task, index = 0) {
  const input = task.window.slicePlan[index];
  if (!input) return;
  const { startedAt } = task.window;
  task.sliceTimer = setTimeout(() => {
    if (task !== playbackCapture) return;
    const at = performance.now();
    if (at - startedAt < input.scheduled_ms) {
      scheduleSliceInput(task, index);
      return;
    }
    task.pendingSlice = task.window.sliceInput(at);
    if (!task.pendingSlice) return;
    slice.value = String(input.slice_percent);
    changeSlice();
    scheduleSliceInput(task, index + 1);
  }, Math.ceil(Math.max(0, input.scheduled_ms - (performance.now() - startedAt))));
}

function publishPlaybackCapture(task, gpuDurations) {
  const report = task.window.report(gpuDurations);
  if (task.comparison) {
    completePlaybackComparison(task, report);
    return;
  }
  if (playbackCaptures.length === 2) playbackCaptures.shift();
  playbackCaptures.push(report);
  showPlaybackCaptures();
  const message = task.scripted
    ? 'Measured slice response. The chamber is paused.'
    : 'Recorded six seconds. The chamber is paused.';
  finishPlaybackCapture(task, message + (task.timestampMissing ? ' GPU timestamps were unavailable.' : ''));
}

async function collectPlaybackTimestamps(task) {
  task.ready = false;
  task.pendingSlice = undefined;
  clearTimeout(task.sliceTimer);
  growing = false;
  task.ui.status.textContent = 'Reading slice frame GPU timestamps…';
  let durations;
  try {
    const readback = task.timestampLab.read_frame_timestamps();
    task.timestampLab = undefined;
    durations = await readback;
  } catch (error) {
    console.warn('Could not read slice frame GPU timestamps.', error);
  }
  if (task !== playbackCapture) return;
  task.timestampMissing ||= !durations?.some(value => Number.isFinite(value) && value > 0);
  publishPlaybackCapture(task, durations);
}

function updatePlaybackCapture() {
  const task = playbackCapture;
  if (!task?.ready || activity) return;
  if (!visible && !attachmentVisible) {
    finishPlaybackCapture(task, 'Recording stopped. Keep the chamber in view.');
    return;
  }
  const runIndex = task.comparison?.reports.length ?? 0;
  const progressOffset = runIndex * captureWindowMs / 1000;
  const { progress, status: notice } = task.ui;
  if (!task.window) {
    if (dirty || frameWork || sampleWork || attachmentWork) return;
    if (task.gpuTimestamps) {
      if (!lab.begin_frame_timestamps(playbackSlicePlan(task.sliceProtocol).length)) {
        finishPlaybackCapture(task, 'Recording stopped. Could not prepare GPU timestamps.');
        return;
      }
      task.timestampLab = lab;
    }
    const [dissolved, rotation, seed] = appliedFieldSettings;
    const renderer = attachmentProfile?.mode ?? 'off';
    const liveChart = renderer === 'readback' || renderer === 'resident';
    const settings = {
      measured_at: new Date().toISOString(),
      runtime: { adapter: lab.adapter(), browser: navigator.userAgent },
      workload: {
        experiment: 'halite', grid_edge: haliteGridEdge, start_step: captureStartStep,
        seed_layout: seed, initial_dissolved_level: dissolved, rotation_degrees: rotation,
      },
      view: {
        mode: attachmentView ? 'attachment' : cut ? 'cutaway' : 'surface',
        slice_percent: cut ? Number(slice.value) : null,
        camera: { ...camera },
        viewport_px: [canvas.width, canvas.height],
      },
      growth_batch: isAdaptiveBatch(growthBatch.value) ? growthBatch.value : Number(growthBatch.value),
      chart: {
        renderer,
        sample_interval_ms: liveChart ? attachmentProfile.intervalMs : null,
        viewport_px: liveChart ? sizeLivePlaybackChart() : null,
        transport: renderer === 'interactive' && transportToggle.checked,
      },
    };
    progress.max = (task.comparison?.runs.length ?? 1) * captureWindowMs / 1000;
    progress.value = progressOffset;
    progress.hidden = false;
    notice.textContent = task.comparison
      ? `Recording ${task.comparison.runs[runIndex].label} · Run ${runIndex + 1} of ${task.comparison.runs.length}…`
      : task.scripted ? 'Recording slice response…' : 'Recording…';
    growing = true;
    lastAdvance = -Infinity;
    resetPlaybackHistory();
    status();
    task.window = createPlaybackCapture(settings, performance.now(), task.sliceProtocol, {
      traceFrames: task.traceFrames, gpuTimestamps: task.gpuTimestamps,
    });
    if (task.scripted && task.sliceProtocol !== 'growth') scheduleSliceInput(task);
    return;
  }
  const at = performance.now();
  if (at >= task.window.endsAt) {
    if (task.gpuTimestamps) collectPlaybackTimestamps(task);
    else publishPlaybackCapture(task);
    return;
  }
  const elapsed = progressOffset + Math.floor((at - task.window.startedAt) / 250) / 4;
  if (progress.value !== elapsed) progress.value = elapsed;
}

function startPlaybackCapture(scripted, comparison) {
  if (!comparison && (scripted ? recordSlicePlayback : recordPlayback).disabled) return;
  const ui = comparison?.ui ?? captureUi;
  if (scripted && typeof lab.frame_submitted_ms !== 'function') {
    ui.status.textContent = 'Rebuild the WebAssembly package to record frame submission times.';
    return;
  }
  const sliceProtocol = comparison?.protocol ?? (scripted ? slicePlaybackSequence.value : 'fixed');
  if (sliceProtocol === 'growth' &&
      (attachmentProfile?.mode !== 'resident' || isAdaptiveBatch(growthBatch.value))) {
    ui.status.textContent = 'Growth-frame inputs require a GPU-resident chart and a fixed growth batch.';
    return;
  }
  const task = playbackCapture = {
    ready: false, scripted, comparison, ui,
    sliceProtocol,
    gpuTimestamps: comparison?.gpuTimestamps ?? (scripted && measurePlaybackGpu.checked && !measurePlaybackGpu.disabled),
    startSlice: scripted && !comparison ? slice.value : undefined,
  };
  task.traceFrames = task.gpuTimestamps || sliceProtocol === 'growth' ||
    (comparison ? hasPlaybackFrameTrace(comparison.reference) : scripted && tracePlaybackFrames.checked);
  captureFileReadId++;
  captureFileStatus.textContent = savedPlaybackCapture ? `Loaded ${savedPlaybackCapture.name}` : '';
  growing = false;
  if (comparison) setMatchedRenderSizes(comparison.sizes);
  if (ui === captureUi) ui.cancel.textContent = comparison ? 'Cancel comparison' : 'Cancel recording';
  ui.cancel.hidden = false;
  if (ui === batchReplayUi || (!visible && !attachmentVisible)) {
    view.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  if (ui === batchReplayUi) ui.cancel.focus({ preventScroll: true });
  preparePlaybackCapture(task);
}

async function preparePlaybackCapture(task) {
  const comparison = task.comparison;
  const run = comparison?.runs[comparison.reports.length];
  task.ui.status.textContent = run
    ? `Preparing ${run.label} · Run ${comparison.reports.length + 1} of ${comparison.runs.length}…`
    : 'Preparing the starting field…';
  const running = () => task === playbackCapture;
  try {
    await analyze('Preparing playback', async active => {
      if (!running()) return;
      if (run) {
        await restorePlaybackSetup(active, comparison.reference, run.batch, running);
        if (running()) task.startSlice = slice.value;
      } else {
        resetField(active);
        warmStart = false;
        clearSampling();
        attachmentReference = undefined;
        resetAttachmentProfile();
        await advanceHalite(active, captureStartStep, running);
      }
      task.ready = running();
    });
  } catch (error) {
    finishPlaybackCapture(task, `${run ? 'Comparison' : 'Recording'} stopped. ${error}`);
  }
}

recordPlayback.addEventListener('click', () => startPlaybackCapture(false));
recordSlicePlayback.addEventListener('click', () => startPlaybackCapture(true));

function startPlaybackComparison({ reference, runs, protocol, showResults, ui = captureUi, gpuTimestamps }) {
  const problem = playbackRestoreProblem(reference);
  const sizes = savedRenderSizes(reference);
  if (problem || !sizes) {
    ui.status.textContent = problem ?? 'The saved sizes exceed the lab’s render limits.';
    return;
  }
  startPlaybackCapture(true, {
    reference, sizes, runs, protocol, showResults, ui, gpuTimestamps, reports: [],
    previousBatch: growthBatch.value, previousSizes: matchedRenderSizes,
  });
}

comparePlaybackGates.addEventListener('click', () => {
  if (comparePlaybackGates.disabled) return;
  const runs = comparePlaybackOrders.checked
    ? [...burstPairPolicies, burstPairPolicies[1], burstPairPolicies[0]] : burstPairPolicies;
  startPlaybackComparison({
    reference: savedPlaybackCapture.report, runs, protocol: 'burst',
    showResults(reports) {
      const result = compareBurstOrders(reports);
      showCompletedBurstComparison(result);
      return result.ordinaryFirst
        ? 'Compared both run orders. The chamber is paused.'
        : 'Compared both burst gates. The chamber is paused.';
    },
  });
});

cancelPlayback.addEventListener('click', () => {
  if (playbackCapture?.ui === captureUi) {
    finishPlaybackCapture(playbackCapture, playbackCapture.comparison ? 'Comparison cancelled.' : 'Recording cancelled.');
  }
});

function inspectBatchReplay(report, index) {
  if (playbackCapture) return;
  capturePanel.hidden = false;
  capturePanel.open = true;
  inspectPlaybackInput(report, index);
}

async function mountBatchReplay() {
  if (pageOptions.get('replay') !== 'halite-batches') return;
  batchReplayPanel.hidden = false;
  if (location.hash === '#batch-replay') batchReplayPanel.scrollIntoView({ block: 'start', behavior: 'instant' });
  batchReplayUi.status.textContent = 'Loading the archived comparison…';
  try {
    archivedBatchReplay = await loadBatchReplay();
    renderBatchReplay(el('batch-replay-archive'), archivedBatchReplay, 'archived', inspectBatchReplay);
    updatePlaybackTimelineChoices();
    batchReplayUi.status.textContent = '';
  } catch {
    archivedBatchReplay = undefined;
    batchReplayUi.status.textContent = 'Could not load the archived comparison. Reload to try again.';
  }
  updateControls();
}

runBatchReplay.addEventListener('click', () => {
  if (runBatchReplay.disabled) return;
  startPlaybackComparison({
    reference: archivedBatchReplay[0], runs: batchReplayRuns, protocol: 'steady',
    ui: batchReplayUi, gpuTimestamps: false,
    showResults(reports) {
      localBatchReplay = reports;
      renderBatchReplay(el('batch-replay-local'), reports, 'local', inspectBatchReplay);
      updatePlaybackTimelineChoices();
      return 'Both runs finished. The chamber is paused.';
    },
  });
});

batchReplayUi.cancel.addEventListener('click', () => {
  if (playbackCapture?.ui === batchReplayUi) finishPlaybackCapture(playbackCapture, 'Replay cancelled.');
});

loadPlaybackCapture.addEventListener('click', () => {
  if (!loadPlaybackCapture.disabled) playbackCaptureFile.click();
});

playbackCaptureFile.addEventListener('change', async () => {
  const [file] = playbackCaptureFile.files;
  playbackCaptureFile.value = '';
  if (!file || loadPlaybackCapture.disabled) return;
  const readId = ++captureFileReadId;
  captureFileStatus.textContent = 'Reading the playback file…';
  try {
    if (file.size > burstComparisonFileLimit) throw new Error('Playback JSON files must be 4 MiB or smaller.');
    const text = await file.text();
    if (readId !== captureFileReadId) return;
    const data = JSON.parse(text);
    if (data?.format === burstComparisonFormat) {
      showCompletedBurstComparison(readBurstComparisonFile(data));
      captureFileStatus.textContent = savedPlaybackCapture ? `Loaded ${savedPlaybackCapture.name}` : '';
      captureStatus.textContent = `Opened comparison ${file.name}.`;
      return;
    }
    if (file.size > captureFileLimit) throw new Error('Playback captures must be 1 MiB or smaller.');
    savedPlaybackCapture = { name: file.name, report: validatePlaybackCapture(data) };
    setMatchedRenderSizes(undefined);
    captureFileStatus.textContent = `Loaded ${file.name}`;
    captureStatus.textContent = '';
    showPlaybackCaptures();
  } catch (error) {
    if (readId === captureFileReadId) {
      captureFileStatus.textContent = error instanceof SyntaxError ? 'Choose a valid playback JSON file.' : error.message;
    }
  }
});

clearPlaybackCapture.addEventListener('click', () => {
  captureFileReadId++;
  savedPlaybackCapture = undefined;
  setMatchedRenderSizes(undefined);
  captureFileStatus.textContent = '';
  captureStatus.textContent = '';
  showPlaybackCaptures();
  loadPlaybackCapture.focus();
});

function playbackRestoreProblem(report) {
  const { yaw, pitch, distance } = report.view.camera;
  const fieldProblem = savedFieldRestoreProblem(report.workload);
  if (fieldProblem) return fieldProblem;
  if (Math.abs(yaw) >= 2 * Math.PI || Math.abs(pitch) > cameraPitchLimit ||
      distance < cameraMinDistance || distance > cameraMaxDistance) {
    return 'The saved camera falls outside the live orbit and zoom controls.';
  }
}

async function restorePlaybackSetup(active, report, batch = report.growth_batch, shouldContinue) {
  const { workload, view: savedView, chart } = report;
  const { yaw, pitch, distance } = savedView.camera;
  if (chart.renderer === 'resident') await active.prepare_profile_chart(liveProfileChart.gpuCanvas, true);
  if (shouldContinue && !shouldContinue()) return;
  await seedSavedHalite(active, workload);
  await advanceHalite(active, workload.start_step, shouldContinue);
  if (shouldContinue && !shouldContinue()) return;
  growthBatch.value = String(batch);
  Object.assign(camera, { yaw, pitch, distance });
  setCut(savedView.mode !== 'surface', savedView.mode === 'attachment');
  if (savedView.slice_percent !== null) slice.value = String(savedView.slice_percent);
  transportToggle.checked = chart.transport;
  if (chart.sample_interval_ms !== null) liveProfileInterval.value = String(chart.sample_interval_ms);
  liveProfileNotice.textContent = '';
  selectAttachmentChart(chart.renderer === 'off' ? 'interactive' : chart.renderer);
  updateLabels();
  sizeCanvas();
}

applyPlaybackCapture.addEventListener('click', async () => {
  if (applyPlaybackCapture.disabled) return;
  const { name, report } = savedPlaybackCapture;
  const { view: savedView, chart } = report;
  const problem = playbackRestoreProblem(report);
  if (problem) {
    captureStatus.textContent = problem;
    return;
  }
  growing = false;
  captureFileReadId++;
  captureFileStatus.textContent = `Loaded ${name}`;
  captureStatus.textContent = 'Applying saved settings…';
  if (!visible && !attachmentVisible) view.scrollIntoView({ block: 'start', behavior: 'instant' });
  try {
    await analyze('Applying saved settings', async active => {
      await restorePlaybackSetup(active, report);
      const protocol = playbackSliceProtocol(report);
      if (protocol !== 'fixed') slicePlaybackSequence.value = protocol;
      tracePlaybackFrames.checked = hasPlaybackFrameTrace(report);
      measurePlaybackGpu.checked = hasPlaybackGpuTimestamps(report);
      if (!matchedRenderSizes) {
        const viewports = [['Canvas', [canvas.width, canvas.height], savedView.viewport_px]];
        if (chart.viewport_px) viewports.push(['Chart', sizeLivePlaybackChart(), chart.viewport_px]);
        playbackSizeStatus.textContent = viewports
          .map(([label, local, saved]) => [label, local.join('×'), saved.join('×')])
          .filter(([, local, saved]) => local !== saved)
          .map(([label, local, saved]) => `${label} size is ${local} here and ${saved} in the saved capture.`)
          .join(' ');
      }
      captureStatus.textContent = `Applied saved settings at step ${format.format(stepCount)}.`;
    });
  } catch (error) {
    captureStatus.textContent = `Could not apply saved settings. ${error}`;
  }
});

function refreshPlaybackMeter(now) {
  if (now < nextPlaybackRefresh) return;
  nextPlaybackRefresh = now + 250;
  const enabled = Boolean(lab && (mineral.value === 'halite' || threeMinerals()));
  if (playbackMeter.hidden === enabled) playbackMeter.hidden = !enabled;
  if (!enabled) {
    playbackRates = undefined;
    return;
  }
  const playing = growing && !activity && !document.hidden &&
    (visible || attachmentVisible) && viewedTrial() === undefined;
  const at = performance.now();
  playbackRates = playing ? playbackRates ?? createPlaybackRates(at) : undefined;
  const rates = playbackRates?.read(at);
  const charts = attachmentProfile && attachmentProfile.mode !== 'interactive' ? rates?.charts : undefined;
  const status = rates ? `Last ${playbackWindowMs / 1000} s` : playing ? 'Measuring…' : 'Paused';
  const values = [
    [playbackMeterState, status],
    [playbackStepsRate, rates?.steps.toFixed(1) ?? '—'],
    [playbackBatchesRate, rates?.batches.toFixed(1) ?? '—'],
    [playbackChartsRate, charts?.toFixed(1) ?? '—'],
  ];
  for (const [node, value] of values) {
    if (node.textContent !== value) node.textContent = value;
  }
}

function showAttachmentProfile() {
  if (attachmentProfile && attachmentProfile.mode !== 'interactive') return;
  const current = attachmentProfile?.latest;
  const reference = attachmentReference;
  const layers = current?.counts.length;
  const layer = layers ? attachmentLayer(Number(slice.value), layers) : undefined;
  const referenceCount = el('attachment-reference-count');
  drawAttachmentProfile(current?.counts, reference?.counts, layer);
  pinAttachment.disabled = !current || Boolean(activity);
  pinAttachment.textContent = reference ? 'Clear reference' : 'Pin current profile';
  el('attachment-reference-key').hidden = referenceCount.hidden = !(reference && current);
  el('attachment-reference-step').textContent = reference ? `· Step ${format.format(reference.step)}` : '';
  referenceCount.textContent = reference && current ? `Reference ${format.format(reference.counts[layer])}` : '';
  el('attachment-count-step').textContent = current ? `· Step ${format.format(current.step)}` : '';
  el('attachment-layer').textContent = layers ? `Layer ${layer} · Eligible` : 'Eligible voxels on slice';
  if (current) {
    const eligible = current.counts[layer];
    const total = layers ** 2;
    el('attachment-count').textContent = `${format.format(eligible)} / ${format.format(total)} (${(100 * eligible / total).toFixed(2)}%)`;
  } else {
    el('attachment-count').textContent = 'Counting…';
  }
  showTransportProfile(current, layer);
}

function showTransportProfile(sample, layer) {
  const visible = transportToggle.checked && Boolean(attachmentProfile);
  el('transport-profile').hidden = !visible;
  if (!visible) return;
  const flow = sample?.flow;
  transportChart.hidden = el('transport-selection').hidden = !flow;
  el('transport-status').textContent = flow ? '' : 'Measuring transport…';
  drawTransportProfile(flow, layer);
  if (!flow) return;
  el('transport-lower-label').textContent = layer === 0 ? 'Bottom wall' : `Below layer ${layer}`;
  el('transport-upper-label').textContent = layer === flow.length - 2 ? 'Top wall' : `Above layer ${layer}`;
  el('transport-lower').textContent = signed(flow[layer], 6);
  el('transport-upper').textContent = signed(flow[layer + 1], 6);
}

function resetAttachmentProfile() {
  const interactive = attachmentChartMode === 'interactive';
  attachmentProfile = lab && attachmentView
    ? { nextAt: -Infinity, mode: attachmentChartMode, intervalMs: interactive ? 250 : Number(liveProfileInterval.value) }
    : undefined;
  attachmentSummary.hidden = !attachmentProfile;
  el('live-paired-interval-control').hidden = interactive;
  el('interactive-attachment-profile').hidden = !interactive;
  liveProfilePanel.hidden = !attachmentProfile || interactive;
  liveProfilePreview.dataset.ready = 'false';
  liveProfileStep.textContent = 'Waiting for the field…';
  liveProfileChart.show(attachmentChartMode);
  showAttachmentProfile();
}

function selectAttachmentChart(mode) {
  attachmentChartMode = liveProfileRenderer.value = mode;
  resetPlaybackHistory();
  resetAttachmentProfile();
}

liveProfileRenderer.addEventListener('change', async () => {
  const mode = liveProfileRenderer.value;
  liveProfileNotice.textContent = '';
  if (mode === 'resident') {
    try {
      await analyze('Preparing GPU chart', active =>
        active.prepare_profile_chart(liveProfileChart.gpuCanvas, true));
    } catch (error) {
      liveProfileRenderer.value = attachmentChartMode;
      liveProfileNotice.textContent = `GPU chart unavailable. ${error}`;
      return;
    }
  }
  selectAttachmentChart(mode);
});

liveProfileInterval.addEventListener('change', () => {
  const profile = attachmentProfile;
  if (!profile || profile.mode === 'interactive') return;
  const nextInterval = Number(liveProfileInterval.value);
  // Recalculate the deadline from the most recent sample. A forced refresh remains due immediately.
  profile.nextAt += nextInterval - profile.intervalMs;
  profile.intervalMs = nextInterval;
  resetPlaybackRates();
});

function showLiveProfileStep(step, rates, capture) {
  liveProfilePreview.dataset.ready = 'true';
  liveProfileStep.textContent = `Step ${format.format(step)}`;
  if (rates && rates === playbackRates) rates.chart(performance.now());
  if (capture && capture === playbackCapture?.window) capture.chart(performance.now(), step);
}

function selectAttachmentLayer(layer) {
  if (playbackCapture) return;
  const layers = attachmentProfile?.latest?.counts.length;
  if (!layers) return;
  slice.value = String(layerHeight(layer, layers));
  changeSlice();
}
pinAttachment.addEventListener('click', () => {
  if (!attachmentProfile?.latest) return;
  attachmentReference = attachmentReference ? undefined : attachmentProfile.latest;
  showAttachmentProfile();
});
transportToggle.addEventListener('change', () => {
  if (!attachmentProfile) return;
  if (transportToggle.checked) attachmentProfile.nextAt = -Infinity;
  showAttachmentProfile();
});

function readAttachmentProfile(active, profile, step, transport, rates, capture) {
  const read = transport
    ? active.read_paired_profiles()
    : active.read_attachment_profile().then(counts => [counts]);
  attachmentWork = read.then(([counts, flow]) => {
    if (active !== lab || profile !== attachmentProfile) return;
    if (profile.mode === 'readback') {
      liveProfileChart.draw(counts, flow);
      showLiveProfileStep(step, rates, capture);
      return;
    }
    profile.latest = { counts, flow, step };
    showAttachmentProfile();
  }).catch(error => {
    if (active === lab && profile === attachmentProfile) {
      unavailable(error, 'The graphics device disconnected. Reload to retry.');
    }
  }).finally(() => { attachmentWork = undefined; });
}

function updateFrame(now) {
  requestAnimationFrame(updateFrame);
  updatePlaybackCapture();
  const task = playbackCapture;
  const capture = task?.ready ? task.window : undefined;
  const trace = capture?.trace;
  trace?.animation(performance.now());
  refreshPlaybackMeter(now);
  if (!lab || frameWork || sampleWork || activity || (!visible && !attachmentVisible)) return;
  const active = lab;
  try {
    const trial = viewedTrial();
    const mode = chamberPlaybackModes[threeMinerals() ? chamberPlaybackMode : 'standard'];
    const advance = trial === undefined && growing && now - lastAdvance >= mode.minimumGap;
    const batch = mineral.value === 'halite' ? growthBatch.value : '2';
    const adaptiveAdvance = advance && isAdaptiveBatch(batch);
    const adaptive = adaptiveAdvance && !reset && !warmStart
      ? adaptiveGrowth : undefined;
    let steps = advance ? (adaptiveAdvance ? 2 : Number(batch)) : 0;
    if (reset) {
      resetField(active);
      steps = 0;
    } else if (warmStart) {
      steps = warmSteps;
    }
    const profile = attachmentProfile;
    const sampling = Boolean(profile && !attachmentWork && now >= profile.nextAt &&
      (steps || profile.nextAt === -Infinity));
    const liveSize = sampling && profile.mode !== 'interactive' ? sizeLivePlaybackChart() : undefined;
    let measure = sampling && (!liveSize || liveSize.every(Boolean));
    if (adaptive) {
      steps = adaptive.choose(measure, cut && sliceChanged, now);
      if (!steps) measure = false;
    }
    const transport = measure && (profile.mode !== 'interactive' || transportToggle.checked);
    const resident = measure && profile.mode === 'resident';
    const [width, height] = resident ? liveSize : [];
    if (!dirty && !steps && !measure) return;
    sizeCanvas();
    const cutMode = cut ? (sharedChamber() ? Number(channel.value) : 1) : 0;
    const scale = viewingDifference() ? Number(differenceScale.value) : undefined;
    const frameStarted = adaptive || trace ? performance.now() : 0;
    const rates = growing && !warmStart && trial === undefined ? playbackRates : undefined;
    const nextSlice = capture && task.sliceProtocol === 'growth' ? capture.nextSlice : undefined;
    const growthSlice = nextSlice && steps && measure === nextSlice.sampled_chart &&
      frameStarted < capture.endsAt && frameStarted - capture.startedAt >= nextSlice.scheduled_ms
      ? nextSlice : undefined;
    let frameSlice = capture ? task.pendingSlice : undefined;
    const timestampFrame = Boolean(task?.timestampLab && (frameSlice || growthSlice) && frameStarted < capture.endsAt);
    const trackSubmission = Boolean(frameSlice || trace);
    const drawn = active.frame(steps, camera.yaw, camera.pitch, camera.distance,
      cutMode, (growthSlice?.slice_percent ?? Number(slice.value)) / 100, trial, scale, attachmentView, measure, transport,
      transport && !resident, width, height, trackSubmission, timestampFrame, mode.tiled && !warmStart && steps > 0);
    if (!drawn) return;
    const submittedAt = trackSubmission ? active.frame_submitted_ms() : undefined;
    if (growthSlice) {
      frameSlice = capture.sliceInput(frameStarted);
      slice.value = String(growthSlice.slice_percent);
      changeSlice();
    }
    if (frameSlice) {
      task.pendingSlice = undefined;
      frameSlice.submitted(submittedAt);
    }
    const timestampSlot = timestampFrame ? active.frame_timestamp_slot() : undefined;
    const completeTrace = trace?.submit(frameStarted, submittedAt, steps, measure, now, timestampSlot);
    warmStart = false;
    if (steps) lastAdvance = now;
    stepCount += steps;
    const sampledStep = stepCount;
    dirty = false;
    sliceChanged = false;
    // Register the frame completion fence before starting the independent map.
    frameWork = active.wait_for_frame().then(() => {
      if (active !== lab) return;
      const completedAt = performance.now();
      if (steps && rates && rates === playbackRates) rates.growth(completedAt, steps);
      const currentAdaptive = adaptive && adaptive === adaptiveGrowth;
      const armedGate = currentAdaptive && adaptive.complete(measure, steps, completedAt - frameStarted, completedAt);
      if (capture && capture === playbackCapture?.window) {
        capture.growth(completedAt, steps);
        frameSlice?.complete(completedAt);
        completeTrace?.(completedAt, armedGate);
      }
      if (currentAdaptive && steps) {
        const text = `Last batch · ${steps} ${steps === 1 ? 'step' : 'steps'}`;
        if (adaptiveGrowthStatus.textContent !== text) adaptiveGrowthStatus.textContent = text;
      }
      canvas.hidden = false;
      poster.hidden = true;
      status();
      if (resident && profile === attachmentProfile) showLiveProfileStep(sampledStep, rates, capture);
    }).catch(error => {
      if (active === lab) unavailable(error, 'The graphics device disconnected. Reload to retry.');
    })
      .finally(() => { frameWork = undefined; });
    if (measure) {
      profile.requestedStep = sampledStep;
      profile.nextAt = now + profile.intervalMs;
      if (!resident) readAttachmentProfile(active, profile, sampledStep, transport, rates, capture);
    }
    if (trackSubmission && !Number.isFinite(submittedAt)) {
      finishPlaybackCapture(task, 'Recording stopped. Frame submission timing was unavailable.');
    }
  } catch (error) {
    if (String(error).startsWith('Live profile chart:')) {
      if (playbackCapture?.window || playbackCapture?.comparison) {
        finishPlaybackCapture(playbackCapture, 'Recording stopped. The GPU chart switched to packed readback.');
      }
      selectAttachmentChart('readback');
      liveProfileNotice.textContent = 'GPU chart unavailable. Showing packed readback.';
      return;
    }
    unavailable(error, 'The graphics device stopped responding. Reload to retry.');
  }
}

function updateLabels() {
  el('salt-value').value = Number(salt.value).toFixed(2);
  el('calcite-value').value = Number(calciteLevel.value).toFixed(2);
  el('fluorite-value').value = Number(fluoriteLevel.value).toFixed(2);
  el('beryl-value').value = Number(berylLevel.value).toFixed(2);
  el('rotation-value').value = `${rotation.value}°`;
  el('slice-value').value = `${slice.value}%`;
}

function resetSettings() {
  reset = true;
  resetPlaybackRates();
  liveGridStatus.hidden = true;
  if (!savedFieldRestore) showRestoreStatus('');
  trialSettings = undefined;
  showReplayStatus('');
  clearSampling();
  attachmentReference = undefined;
  resetAttachmentProfile();
  trialView.value = 'live';
  el('trial-view-control').hidden = el('shared-trials').hidden = true;
  sharedTrialStatus.textContent = 'Run matched trials to compare mineral growth.';
  el('competition-results').hidden = true;
  el('inventory-results').hidden = true;
  el('competition-status').hidden = sharedChamber();
  el('competition-status').textContent = layout.value === 'single'
    ? 'Choose a pair layout to compare its growth.'
    : 'Both trials start fresh with the current dissolved level and rotation.';
  updateControls();
  updateLegend();
}

for (const slider of [salt, calciteLevel, fluoriteLevel, berylLevel, rotation]) {
  slider.addEventListener('input', updateLabels);
  slider.addEventListener('change', resetSettings);
}
layout.addEventListener('change', () => {
  layouts[mineral.value] = layout.value;
  resetSettings();
});
mineral.addEventListener('change', () => {
  chamberPlaybackStatus.hidden = true;
  if (mineral.value !== 'halite') setMatchedRenderSizes(undefined);
  layout.value = layouts[mineral.value];
  Object.assign(camera, minerals[mineral.value].camera);
  updateMaterial();
  resetSettings();
  showBenchmark();
});
liveGrid.addEventListener('change', async () => {
  const size = Number(liveGrid.value);
  if (liveGrid.disabled || size === haliteGridEdge) return;
  liveGridStatus.hidden = true;
  try {
    await analyze(`Preparing ${size}³ halite`, async active => {
      const settings = experimentParameters();
      await active.set_halite_grid(size, ...settings.slice(0, 3));
      resetSettings();
      startFreshField(active, settings);
      warmStart = false;
    });
  } catch (error) {
    liveGrid.value = String(haliteGridEdge);
    liveGridStatus.textContent = `Could not prepare the ${size}³ field. ${error}`;
    liveGridStatus.hidden = false;
  }
});
grid.addEventListener('change', showBenchmark);
benchmarkGridSet.addEventListener('change', selectBenchmarkGridSet);
startingField.addEventListener('change', showBenchmark);
benchmarkDispatch.addEventListener('change', () => {
  updateControls();
  showBenchmark();
});
function changeSlice() {
  if (growing && cut && adaptiveBurstPolicy(growthBatch.value)) adaptiveGrowth.observeSlice(performance.now());
  clearSampling();
  updateLabels();
  if (attachmentProfile) showAttachmentProfile();
  sliceChanged = true;
  dirty = true;
}
slice.addEventListener('input', changeSlice);
el('reset').addEventListener('click', resetSettings);
chamberPlayback.addEventListener('change', async () => {
  const next = chamberPlayback.value;
  if (chamberPlayback.disabled || !Object.hasOwn(chamberPlaybackModes, next)) {
    chamberPlayback.value = chamberPlaybackMode;
    return;
  }
  chamberPlaybackStatus.hidden = true;
  if (chamberPlaybackModes[next].tiled && !tiledChamberReady) {
    const hadFocus = document.activeElement === chamberPlayback;
    chamberPlaybackStatus.textContent = 'Preparing the tiled GPU pipeline…';
    chamberPlaybackStatus.hidden = false;
    try {
      await analyze('Preparing tiled growth', async active => {
        await active.prepare_chamber_frame_tiling();
        if (active !== lab) throw new Error('The graphics device disconnected.');
        tiledChamberReady = true;
      });
      chamberPlaybackStatus.hidden = true;
    } catch (error) {
      chamberPlayback.value = chamberPlaybackMode;
      chamberPlaybackStatus.textContent = `Could not prepare tiled growth. ${error}`;
      chamberPlaybackStatus.hidden = false;
      return;
    } finally {
      if (hadFocus && document.activeElement === document.body) chamberPlayback.focus({ preventScroll: true });
    }
  }
  chamberPlayback.value = chamberPlaybackMode = next;
  resetPlaybackRates();
});
play.addEventListener('click', () => {
  growing = !growing;
  resetPlaybackRates();
  if (growing) showRestoreStatus('');
  if (!growing && attachmentProfile && attachmentProfile.requestedStep !== stepCount) {
    attachmentProfile.nextAt = -Infinity;
  }
  status();
});

function setCut(value, showAttachment = false) {
  clearSampling();
  if (cut !== value || showAttachment !== attachmentView) resetPlaybackHistory();
  cut = value;
  tracePlaybackFrames.disabled = slicePlaybackSequence.disabled = recordSlicePlayback.disabled = recordPlayback.disabled || !cut;
  const nextAttachmentView = cut && showAttachment && mineral.value === 'halite';
  if (nextAttachmentView !== attachmentView) {
    attachmentView = nextAttachmentView;
    slice.min = attachmentView ? '-99' : '-80';
    slice.max = attachmentView ? '99' : '80';
    updateLabels();
    resetAttachmentProfile();
  }
  el('cut').setAttribute('aria-pressed', String(cut && !attachmentView));
  el('surface').setAttribute('aria-pressed', String(!cut));
  attachment.setAttribute('aria-pressed', String(attachmentView));
  el('slice-control').hidden = !cut;
  el('channel-control').hidden = !cut || !sharedChamber();
  updateLegend();
  dirty = true;
}
function updateLegend() {
  const trial = viewedTrial();
  const difference = viewingDifference();
  view.classList.toggle('difference-view', difference);
  view.classList.toggle('attachment-view', attachmentView);
  el('view-help').textContent = samplingView()
    ? (samplingLine() ? 'Pick two points on the slice. Shift + arrows move the cursor, and Enter picks a point.'
      : 'Click or tap to probe. Enter samples the center. Shift + arrows move the probe.')
    : 'Drag or use the arrow keys to orbit. Scroll or use + and − to zoom.';
  el('slice-tools').hidden = !difference;
  profileReadout.hidden = !difference || !lineTool;
  el('legend').hidden = difference || (!cut && !sharedChamber());
  el('legend').toggleAttribute('data-attachment', attachmentView);
  el('legend-material').textContent = sharedChamber() ? 'Halite' : 'Solid';
  el('legend-halite').hidden = trial > 1;
  const secondVisible = sharedChamber() && (trial === undefined || trial === 0 || trial === 2);
  el('legend-calcite').hidden = !secondVisible || haliteBeryl();
  el('legend-beryl').hidden = !secondVisible || !haliteBeryl();
  el('legend-fluorite').hidden = !threeMinerals() || (trial > 0 && trial !== 3);
  el('legend-solute').hidden = !cut || attachmentView;
  el('legend-attachment').hidden = el('legend-inactive').hidden = el('attachment-note').hidden = !attachmentView;
  const name = channel.selectedOptions[0].text.toLowerCase();
  el('legend-channel').textContent = sharedChamber() ? `Dissolved ${name}` : 'Dissolved material';
  el('difference-legend').hidden = el('difference-scale-control').hidden = !difference;
  if (difference) {
    el('difference-title').textContent = `Dissolved ${name} · shared − alone`;
    const scale = Number(differenceScale.value).toFixed(2);
    el('difference-low').value = `−${scale}`;
    el('difference-high').value = `+${scale}`;
  }
}
el('surface').addEventListener('click', () => setCut(false));
el('cut').addEventListener('click', () => setCut(true));
attachment.addEventListener('click', () => setCut(true, true));
channel.addEventListener('change', () => {
  clearSampling();
  updateLegend();
  dirty = true;
});
differenceScale.addEventListener('change', () => {
  updateLegend();
  dirty = true;
});
function showTrial(forceCut = false) {
  const trial = viewedTrial();
  if (trial > 0) channel.value = String(trial);
  setCut(cut || forceCut || viewingDifference());
  updateControls();
  status();
}
trialView.addEventListener('change', () => showTrial());

function clearSampling() {
  if (probeSelection) {
    probeSelection = pendingProbe = undefined;
    probeReadout.hidden = probeMarker.hidden = true;
  }
  if (line.cursor) {
    line = { pending: [] };
    profilePlot.clear();
    for (const id of ['profile-start', 'profile-end', 'profile-segment', 'profile-cursor', 'profile-result']) el(id).hidden = true;
    el('replay-differences').hidden = true;
  }
  if (lineTool) el('profile-status').textContent = 'Select point A on the slice.';
}

function setSamplingTool(useLine) {
  if (lineTool === useLine) return;
  lineTool = useLine;
  clearSampling();
  el('sample-point').setAttribute('aria-pressed', String(!lineTool));
  el('sample-line').setAttribute('aria-pressed', String(lineTool));
  updateLegend();
}
el('sample-point').addEventListener('click', () => setSamplingTool(false));
el('sample-line').addEventListener('click', () => setSamplingTool(true));
el('download-profile').addEventListener('click', () => {
  if (!profileReadout.hidden && !profileResult.hidden && line.result) downloadProfile(line.result);
});

function probeStatus(message) {
  el('probe-status').textContent = message;
  el('probe-values').hidden = el('attachment-values').hidden = attachmentTransport.hidden = probeMarker.hidden = true;
  probeReadout.hidden = false;
}

function signed(value, digits) {
  const magnitude = Math.abs(value).toFixed(digits);
  const sign = Number(magnitude) === 0 ? '' : value < 0 ? '−' : '+';
  return `${sign}${magnitude}`;
}

function positionMarker(marker, selection) {
  if (matchedRenderSizes) {
    const rect = canvas.getBoundingClientRect();
    const bounds = view.getBoundingClientRect();
    marker.style.left = `${rect.left - bounds.left + rect.width * selection.x}px`;
    marker.style.top = `${rect.top - bounds.top + rect.height * selection.y}px`;
  } else {
    marker.style.left = `${100 * selection.x}%`;
    marker.style.top = `${100 * selection.y}%`;
  }
  marker.hidden = false;
}

function showProbe(values, selection) {
  if (!values.length) {
    probeStatus('This point is outside the slice.');
    return;
  }
  const [shared, alone, delta, sharedLiquid, aloneLiquid, x, z] = values;
  el('probe-status').textContent = `Point probe · X ${signed(x, 3)} · Z ${signed(z, 3)}`;
  el('probe-shared').textContent = shared.toFixed(6);
  el('probe-alone').textContent = alone.toFixed(6);
  el('probe-delta').textContent = signed(delta, 6);
  el('probe-shared-liquid').textContent = `Liquid ${(sharedLiquid * 100).toFixed(2)}%`;
  el('probe-alone-liquid').textContent = `Liquid ${(aloneLiquid * 100).toFixed(2)}%`;
  positionMarker(probeMarker, selection);
  el('probe-values').hidden = false;
}

function showAttachmentProbe(values, selection, sampledStep) {
  if (!values.length) {
    probeStatus('This point is outside the slice.');
    return;
  }
  const [dissolved, support, room, x, y, z, eligible, saturation, minimumSupport, before,
    west, east, down, up, back, front, walls] = values;
  el('probe-status').textContent = `${eligible ? 'Eligible' : 'Inactive'} · voxel (${x}, ${y}, ${z}) · sampled at step ${format.format(sampledStep)}`;
  el('attachment-dissolved').textContent = dissolved.toFixed(6);
  el('attachment-dissolved-rule').textContent = `${dissolved > saturation ? 'Above' : 'At or below'} saturation (${saturation.toFixed(2)})`;
  el('attachment-support').textContent = `${(100 * support).toFixed(3)}%`;
  el('attachment-support-rule').textContent = support > minimumSupport ? 'Enough solid support' : `Needs more than ${(100 * minimumSupport).toFixed(0)}% support`;
  el('attachment-room').textContent = `${(100 * Math.max(room, 0)).toFixed(3)}%`;
  el('attachment-room-rule').textContent = room > 0 ? 'Space available' : 'Voxel is full';
  positionMarker(probeMarker, selection);
  el('attachment-values').hidden = false;
  showAttachmentTransport(before, [west, east, down, up, back, front], walls);
}

function showAttachmentTransport(before, faces, walls) {
  el('attachment-before').textContent = before.toFixed(6);
  el('attachment-net').textContent = signed(faces.reduce((total, value) => total + value, 0), 6);
  const peak = Math.max(...faces.map(Math.abs));
  for (const [index, face] of attachmentFaces.entries()) {
    const value = faces[index];
    face.querySelector('strong').textContent = signed(value, 6);
    face.querySelector('small').hidden = (walls & (1 << index)) === 0;
    face.dataset.flow = value < 0 ? 'out' : 'in';
    face.style.setProperty('--reach', (peak === 0 ? 0 : 50 * Math.abs(value) / peak) + '%');
  }
  attachmentTransport.hidden = false;
}

async function placeLinePoint(active, picks, selection, values) {
  const message = el('profile-status');
  if (!values.length) {
    message.textContent = 'Choose a point inside the slice.';
    return;
  }
  const point = { selection, x: values[5], z: values[6] };
  if (!picks.start || picks.end) {
    picks.start = point;
    picks.end = picks.result = undefined;
    positionMarker(el('profile-start'), selection);
    el('profile-end').hidden = el('profile-segment').hidden = profileResult.hidden = true;
    el('replay-differences').hidden = true;
    profilePlot.clear();
    message.textContent = 'Select point B on the slice.';
    return;
  }
  const start = picks.start;
  if (Math.hypot(point.x - start.x, point.z - start.z) < 1e-5) {
    message.textContent = 'Choose a different point for B.';
    return;
  }
  message.textContent = 'Sampling the line…';
  const mineralIndex = Number(channel.value);
  const sliceY = Number(slice.value) / 100;
  const trial = trialSettings;
  const selected = sharedPhases()[mineralIndex - 1];
  const result = await active.profile_difference(start.x, start.z, point.x, point.z, mineralIndex, sliceY);
  if (active !== lab || picks !== line) return;
  showLineProfile(picks, { trial, mineral: selected, sliceY, start, end: point, values: result });
}

function showLineProfile(picks, result) {
  const { start, end, values } = result;
  picks.start = start;
  picks.end = end;
  picks.cursor ??= end.selection;
  picks.result = result;
  positionMarker(el('profile-start'), start.selection);
  positionMarker(el('profile-end'), end.selection);
  const segment = el('profile-segment');
  const rect = canvas.getBoundingClientRect();
  const dx = (end.selection.x - start.selection.x) * rect.width;
  const dy = (end.selection.y - start.selection.y) * rect.height;
  segment.style.width = `${Math.hypot(dx, dy)}px`;
  segment.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
  positionMarker(segment, start.selection);
  el('profile-status').textContent = `${values.length / 4} samples · ${values.at(-4).toFixed(3)} chamber units from A to B`;
  profileResult.hidden = false;
  profilePlot.show(values);
}

async function measureSamples() {
  // Serialize GPU use. Keep every line endpoint in order and coalesce point moves.
  while (samplingView()) {
    const mode = samplingView();
    const picks = samplingLine() ? line : undefined;
    const selection = picks ? picks.pending.shift() : pendingProbe;
    if (!selection) return;
    pendingProbe = undefined;
    const active = lab;
    const current = () => active && active === lab && mode === samplingView() &&
      (picks ? picks === line : selection === probeSelection);
    await frameWork;
    if (!current()) continue;
    try {
      const ray = [selection.x, selection.y, camera.yaw, camera.pitch, camera.distance];
      const sliceY = Number(slice.value) / 100;
      const sampledStep = stepCount;
      const values = mode === 'attachment'
        ? await active.probe_attachment(...ray, sliceY)
        : await active.probe_difference(...ray, Number(channel.value), sliceY);
      if (!current()) continue;
      if (picks) await placeLinePoint(active, picks, selection, values);
      else if (mode === 'attachment') showAttachmentProbe(values, selection, sampledStep);
      else showProbe(values, selection);
    } catch (error) {
      if (!current()) continue;
      if (picks) el('profile-status').textContent = `The line could not be sampled. ${error}`;
      else probeStatus(`The point could not be sampled. ${error}`);
    }
  }
}

function slicePoint(x, y) {
  return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
}

function selectSample(x, y) {
  if (!lab || activity || playbackCapture || !samplingView() || (attachmentView && reset)) return;
  const selection = slicePoint(x, y);
  if (samplingLine()) {
    line.cursor = selection;
    line.pending.push(selection);
    el('profile-cursor').hidden = true;
  } else {
    probeSelection = pendingProbe = selection;
    probeStatus('Sampling the slice…');
  }
  sampleWork ??= measureSamples().finally(() => { sampleWork = undefined; });
}

function orbit(deltaYaw, deltaPitch) {
  if (playbackCapture) return;
  clearSampling();
  camera.yaw = (camera.yaw + deltaYaw) % (2 * Math.PI);
  camera.pitch = Math.max(-cameraPitchLimit, Math.min(cameraPitchLimit, camera.pitch + deltaPitch));
  dirty = true;
}

function zoom(factor) {
  if (playbackCapture) return;
  clearSampling();
  camera.distance = Math.max(cameraMinDistance, Math.min(cameraMaxDistance, camera.distance * factor));
  dirty = true;
}

canvas.addEventListener('pointerdown', event => {
  if (pointer || event.button !== 0) return;
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', event => {
  if (pointer?.id !== event.pointerId) return;
  if (samplingView() && !pointer.moved && Math.hypot(pointer.x - event.clientX, pointer.y - event.clientY) < 5) return;
  pointer.moved = true;
  orbit((pointer.x - event.clientX) * 0.009, (event.clientY - pointer.y) * 0.009);
  pointer.x = event.clientX;
  pointer.y = event.clientY;
});
canvas.addEventListener('pointerup', event => {
  if (pointer?.id !== event.pointerId) return;
  const tap = !pointer.moved && Math.hypot(pointer.x - event.clientX, pointer.y - event.clientY) < 5;
  pointer = undefined;
  if (tap && samplingView()) {
    const rect = canvas.getBoundingClientRect();
    selectSample((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
  }
});
canvas.addEventListener('lostpointercapture', event => { if (pointer?.id === event.pointerId) pointer = undefined; });
canvas.addEventListener('wheel', event => {
  event.preventDefault();
  zoom(Math.exp(Math.max(-100, Math.min(100, event.deltaY)) * 0.0025));
}, { passive: false });
canvas.addEventListener('keydown', event => {
  if (samplingView() && event.key === 'Enter') {
    const cursor = samplingLine() ? line.cursor : undefined;
    if (!samplingLine() || !event.repeat) selectSample(cursor?.x ?? 0.5, cursor?.y ?? 0.5);
    event.preventDefault();
    return;
  }
  if (samplingView() && event.shiftKey) {
    const offset = { ArrowLeft: [-0.025, 0], ArrowRight: [0.025, 0], ArrowUp: [0, -0.025], ArrowDown: [0, 0.025] }[event.key];
    if (offset) {
      const prior = samplingLine() ? line.cursor : probeSelection;
      const x = (prior?.x ?? 0.5) + offset[0];
      const y = (prior?.y ?? 0.5) + offset[1];
      if (samplingLine() && !activity) {
        line.cursor = slicePoint(x, y);
        positionMarker(el('profile-cursor'), line.cursor);
      } else if (!samplingLine()) selectSample(x, y);
      event.preventDefault();
      return;
    }
  }
  switch (event.key) {
    case 'ArrowLeft': orbit(-0.12, 0); break;
    case 'ArrowRight': orbit(0.12, 0); break;
    case 'ArrowUp': orbit(0, 0.12); break;
    case 'ArrowDown': orbit(0, -0.12); break;
    case '+': case '=': zoom(0.91); break;
    case '-': zoom(1.10); break;
    default: return;
  }
  event.preventDefault();
});

const renderObserver = new ResizeObserver(entries => {
  for (const { target } of entries) {
    if (target === view) {
      if (playbackCapture?.window) finishPlaybackCapture(playbackCapture, 'Recording stopped. The view changed size.');
      clearSampling();
      dirty = true;
      if (matchedRenderSizes) fitRenderTarget(view, matchedRenderSizes.canvas);
    } else if (matchedRenderSizes?.chart) {
      fitRenderTarget(liveProfilePreview, matchedRenderSizes.chart);
    }
  }
});
renderObserver.observe(view);
renderObserver.observe(liveProfilePreview);
globalThis.addEventListener('resize', () => {
  if (playbackCapture?.window) finishPlaybackCapture(playbackCapture, 'Recording stopped. The view changed size.');
});
const viewerObserver = new IntersectionObserver(entries => {
  const wasVisible = visible || attachmentVisible;
  for (const entry of entries) {
    if (entry.target === view) visible = entry.isIntersecting;
    else attachmentVisible = entry.isIntersecting;
  }
  if (wasVisible !== (visible || attachmentVisible)) resetPlaybackRates();
});
viewerObserver.observe(view);
viewerObserver.observe(attachmentSummary);

function drawLattice(ctx) {
  const points = [];
  const map = new Map();
  for (let z = -1; z <= 1; z++) {
    for (let y = -1; y <= 1; y++) {
      for (let x = -1; x <= 1; x++) {
        const bx = x * 0.78 - z * 0.625;
        const bz = x * 0.625 + z * 0.78;
        const p = { x: 235 + 65 * bx, y: 125 - 55 * (y * 0.84 - bz * 0.54), depth: y * 0.54 + bz * 0.84,
          sodium: (x + y + z) % 2 === 0 };
        points.push(p);
        map.set(`${x},${y},${z}`, p);
      }
    }
  }
  ctx.lineWidth = 1;
  for (const a of [-1, 1]) {
    for (const b of [-1, 1]) {
      for (const axis of [0, 1, 2]) {
        const start = [a, b];
        const end = [a, b];
        start.splice(axis, 0, -1);
        end.splice(axis, 0, 1);
        const p = map.get(start.join(','));
        const q = map.get(end.join(','));
        ctx.strokeStyle = '#607868';
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
      }
    }
  }
  const center = map.get('0,0,0');
  for (const key of ['1,0,0', '-1,0,0', '0,1,0', '0,-1,0', '0,0,1', '0,0,-1']) {
    const p = map.get(key);
    ctx.strokeStyle = '#ba9866';
    ctx.beginPath(); ctx.moveTo(center.x, center.y); ctx.lineTo(p.x, p.y); ctx.stroke();
  }
  points.sort((a, b) => a.depth - b.depth).forEach(p => {
    const r = (p.sodium ? 8 : 11) + p.depth * 0.7;
    const paint = ctx.createRadialGradient(p.x - r * 0.33, p.y - r * 0.33, 0, p.x, p.y, r);
    paint.addColorStop(0, p.sodium ? '#ffe0a2' : '#c6f9d7');
    paint.addColorStop(1, p.sodium ? '#a1683a' : '#35765e');
    ctx.fillStyle = paint;
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
  });
}

function drawCalciteHabit(ctx) {
  const normals = Array.from({ length: 3 }, (_, i) => calciteNormals.slice(i * 3, i * 3 + 3));
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dual = normals.map((_, i) => cross(normals[(i + 1) % 3], normals[(i + 2) % 3]));
  const determinant = dual[0].reduce((sum, value, i) => sum + value * normals[0][i], 0);
  const project = ([x, y, z]) => {
    const across = 0.86 * x - 0.51 * z;
    const depth = 0.51 * x + 0.86 * z;
    return [235 + 63 * across, 125 - 59 * (0.92 * y - 0.39 * depth), 0.39 * y + 0.92 * depth];
  };
  const signs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const faces = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [-1, 1]) {
      const points = signs.map(pair => {
        const offset = [...pair];
        offset.splice(axis, 0, sign);
        return project(dual[0].map((_, coordinate) =>
          offset.reduce((sum, k, i) => sum + k * dual[i][coordinate], 0) / determinant));
      });
      faces.push({ points, color: ['#8ab9d5', '#507f9a', '#3c627e'][axis], depth: points.reduce((sum, p) => sum + p[2], 0) });
    }
  }

  const [lower, upper] = [project([0, -1.94, 0]), project([0, 1.94, 0])];
  ctx.strokeStyle = '#f2c495';
  ctx.lineWidth = 1.4;
  ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(lower[0], lower[1]); ctx.lineTo(upper[0], upper[1]); ctx.stroke();
  ctx.setLineDash([]);
  faces.sort((a, b) => a.depth - b.depth).forEach(face => {
    ctx.beginPath();
    face.points.forEach(([x, y], i) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
    ctx.closePath();
    ctx.fillStyle = face.color;
    ctx.fill();
    ctx.strokeStyle = '#c1e6f9';
    ctx.lineWidth = 1.3;
    ctx.stroke();
  });
}

function drawFluoriteHabit(ctx) {
  const faces = [];
  const project = ([x, y, z]) => {
    const depth = 0.52 * x + 0.85 * z;
    return [235 + 93 * (0.85 * x - 0.52 * z), 125 - 98 * (0.90 * y - 0.44 * depth), 0.44 * y + 0.90 * depth];
  };
  for (const x of [-1, 1]) {
    for (const y of [-1, 1]) {
      for (const z of [-1, 1]) {
        const points = [[x, 0, 0], [0, y, 0], [0, 0, z]].map(project);
        faces.push({ points, depth: points.reduce((sum, p) => sum + p[2], 0), light: 54 + 9 * y - 5 * x + 3 * z });
      }
    }
  }
  for (const { points, light } of faces.sort((a, b) => a.depth - b.depth)) {
    ctx.beginPath();
    points.forEach(([x, y], i) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
    ctx.closePath();
    ctx.fillStyle = `hsl(274 46% ${light}%)`;
    ctx.fill();
    ctx.strokeStyle = '#e2c9fa';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
}

function drawBerylHabit(ctx) {
  const rings = [-1.55, 1.55].map(height => Array.from({ length: 6 }, (_, i) => {
    const angle = (i + 0.33) * Math.PI / 3;
    const depth = Math.sin(angle);
    return [235 + 59 * Math.cos(angle), 125 - 51 * (0.91 * height - 0.42 * depth), 0.42 * height + 0.91 * depth];
  }));
  const faces = [
    { points: rings[0], color: '#285a50' },
    { points: rings[1], color: '#a2e7d1' },
    ...rings[0].map((point, i) => {
      const next = (i + 1) % 6;
      return { points: [point, rings[0][next], rings[1][next], rings[1][i]], color: `hsl(161 43% ${47 + 16 * Math.cos(i * Math.PI / 3)}%)` };
    }),
  ];
  const depth = ({ points }) => points.reduce((sum, p) => sum + p[2], 0) / points.length;
  for (const { points, color } of faces.sort((a, b) => depth(a) - depth(b))) {
    ctx.beginPath();
    points.forEach(([x, y], i) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#c9f1e2';
    ctx.lineWidth = 1.3;
    ctx.stroke();
  }
}

function updateMaterial() {
  const specimen = minerals[mineral.value];
  const isCalcite = mineral.value === 'calcite';
  const isFluorite = mineral.value === 'fluorite';
  const isBeryl = mineral.value === 'beryl';
  const withBeryl = haliteBeryl();
  const shared = sharedChamber();
  const three = threeMinerals();
  document.documentElement.dataset.mineral = mineral.value;
  el('intro-chamber').href = el('walkthrough-chamber').href = three ? '#lab' : `${walkthroughChamber}#lab`;
  el('shared-chamber-study').hidden = !three;
  el('mineral-tag').textContent = specimen.name;
  el('formula').textContent = specimen.formula;
  const capturedCutaway = guidedChamber && three;
  const posterSource = capturedCutaway ? './chamber-step-120-cutaway.jpg' : specimen.poster;
  if (poster.getAttribute('src') !== posterSource) poster.src = posterSource;
  poster.alt = capturedCutaway
    ? 'Gold halite, blue calcite, and violet fluorite in a captured cutaway at step 120.'
    : specimen.alt;
  el('habit-title').textContent = specimen.title;
  el('habit-text').textContent = specimen.habit;
  el('mineral-study').href = specimen.study;
  el('mineral-study').textContent = specimen.studyLabel;
  canvas.setAttribute('aria-label', `Orbitable ${specimen.name.toLowerCase()} simulation`);
  const diagramLabels = {
    halite: 'A rock-salt unit cell with alternating sodium and chloride ions.',
    calcite: 'A calcite rhombohedron with six equivalent facets and a marked threefold axis.',
    fluorite: 'A fluorite octahedron with eight triangular faces.',
    beryl: 'An elongated beryl prism with six rectangular side faces and two hexagonal end faces.',
    mixed: 'A halite unit cell and a calcite rhombohedron.',
    'halite-beryl': 'A halite unit cell and an elongated hexagonal beryl prism.',
    chamber: 'A halite unit cell, a calcite rhombohedron, and a fluorite octahedron.',
  };
  el('lattice').setAttribute('aria-label', diagramLabels[mineral.value]);
  el('halite-key').hidden = mineral.value !== 'halite';
  el('calcite-key').hidden = !isCalcite;
  el('fluorite-key').hidden = !isFluorite;
  el('beryl-key').hidden = !isBeryl;
  el('mixed-key').hidden = !shared;
  el('calcite-mixed-key').hidden = withBeryl;
  el('beryl-mixed-key').hidden = !withBeryl;
  el('fluorite-mixed-key').hidden = !three;
  const ctx = el('lattice').getContext('2d');
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (three) {
    for (const [i, draw] of [drawLattice, drawCalciteHabit, drawFluoriteHabit].entries()) {
      if (draw === drawCalciteHabit && !calciteNormals) continue;
      ctx.save();
      ctx.translate(-44 + i * 155, 62);
      ctx.scale(0.52, 0.52);
      draw(ctx);
      ctx.restore();
    }
  } else if (shared) {
    ctx.save();
    ctx.translate(-45, 39);
    ctx.scale(0.69, 0.69);
    drawLattice(ctx);
    ctx.translate(340, 0);
    if (withBeryl) drawBerylHabit(ctx);
    else if (calciteNormals) drawCalciteHabit(ctx);
    ctx.restore();
  } else if (isCalcite) {
    if (calciteNormals) drawCalciteHabit(ctx);
  } else if (isFluorite) {
    drawFluoriteHabit(ctx);
  } else if (isBeryl) {
    drawBerylHabit(ctx);
  } else {
    drawLattice(ctx);
  }
  layout.disabled = shared || isBeryl;
  el('competition').hidden = el('growth-link').hidden = isBeryl;
  el('calcite-control').hidden = calciteLevel.disabled = !shared || withBeryl;
  el('fluorite-control').hidden = fluoriteLevel.disabled = !three;
  el('beryl-control').hidden = berylLevel.disabled = !withBeryl;
  el('second-channel').textContent = withBeryl ? 'Beryl' : 'Calcite';
  el('second-trial').textContent = withBeryl ? 'Beryl alone' : 'Calcite alone';
  el('fluorite-channel').hidden = el('fluorite-channel').disabled = !three;
  el('fluorite-trial').hidden = el('fluorite-trial').disabled = !three;
  if (!three && channel.value === '3') channel.value = '1';
  for (const row of document.querySelectorAll('.fluorite-inventory')) row.hidden = !three;
  for (const row of document.querySelectorAll('.calcite-inventory')) row.hidden = withBeryl;
  for (const row of document.querySelectorAll('.beryl-inventory')) row.hidden = !withBeryl;
  el('inventory-values').classList.toggle('three', three);
  salt.min = shared ? '0' : haliteMinimumDissolved;
  el('salt-label').textContent = shared ? 'Dissolved halite' : 'Initial dissolved level';
  el('growth-link').textContent = shared ? 'Growth trials' : 'Competition';
  el('competition-title').textContent = shared ? 'Compare mineral growth' : 'Growing together';
  el('growth-description').textContent = shared
    ? 'Measure how much solid each mineral gains alone and alongside other seeds. Use the cutaway to inspect the final dissolved fields.'
    : 'How much material does a crystal gain when it has a neighbor? Compare the selected pair with the same left seed growing alone.';
  el('growth-metric').textContent = shared ? 'Matched 120-step trials' : 'Competition for solute';
  el('growth-detail').textContent = shared ? 'Uses your current dissolved levels and lattice rotation.' : 'New solid material in the left half after 120 steps, in model units.';
  compare.textContent = shared ? 'Check inventory' : 'Compare growth';
  compare.classList.toggle('primary', !shared);
  el('competition-status').hidden = shared;
  compareShared.hidden = sharedTrialStatus.hidden = !shared;
  setCut(cut, attachmentView);
  updateLabels();
}

const benchmarkFields = { fresh: 'Fresh seed', grown: 'Pre-grown' };
const showScalingChart = createScalingChart(el('bench-scaling'));

function selectedBenchmarkMode() {
  return mineral.value === 'chamber' ? benchmarkDispatch.value : 'standard';
}

function selectedBenchmarkField(mode) {
  return mode === 'split' ? 'grown' : startingField.value;
}

function benchmarkKey(experiment, mode, size) {
  return `${experiment}/${mode}/${size}`;
}

function benchmarkWorkload(experiment, field, mode) {
  const label = `${minerals[experiment].name} · ${benchmarkFields[field]}`;
  return mode === 'split' ? `${label} · Split dispatch` : label;
}

function updateBenchmarkStudyLinks() {
  const boundary = benchmarkGridSet.value === 'boundary' && selectedBenchmarkMode() !== 'split';
  el('bench-boundary-study').hidden = !boundary || haliteBeryl();
  el('bench-halite-beryl-study').hidden = !boundary || !haliteBeryl();
}

function selectBenchmarkGridSet() {
  const selection = benchmarkGridSet.value;
  const { edges, sweepLabel, chartTitle } = benchmarkGridSets[selection];
  const boundary = selection === 'boundary';
  const size = Number(grid.value);
  grid.replaceChildren(...edges.map(edge => new Option(`${edge}³`, edge)));
  grid.value = edges.includes(size) ? size : 64;
  run.classList.toggle('primary', !boundary);
  runSweep.classList.toggle('primary', boundary);
  runSweep.textContent = sweepLabel;
  el('scaling-title').textContent = chartTitle;
  updateBenchmarkStudyLinks();
  if (lab) showBenchmark();
}

function benchmarkGrids(experiment, field, mode, edges = benchmarkGridSets[benchmarkGridSet.value].edges) {
  return edges.map(size => {
    const report = benchmarkReports.get(benchmarkKey(experiment, mode, size));
    const measurement = report?.fields[field];
    return {
      size,
      workload: size ** 3 * benchmarkProtocol.steps,
      results: measurement?.samples,
      pipeline: measurement?.pipeline,
      boundaryPipeline: measurement?.boundaryPipeline,
      partition: measurement?.partition,
      measuredAt: measurement?.measuredAt,
      workgroups: measurement?.workgroups,
    };
  });
}

function updateBenchmarkDownload() {
  const mode = selectedBenchmarkMode();
  downloadBenchmark.disabled = !lab || Boolean(activity) ||
    !benchmarkGrids(mineral.value, selectedBenchmarkField(mode), mode).some(grid => grid.results);
}

function showBenchmarkScaling() {
  if (!lab) return;
  const experiment = mineral.value;
  const mode = selectedBenchmarkMode();
  const field = selectedBenchmarkField(mode);
  showScalingChart(benchmarkWorkload(experiment, field, mode), benchmarkGrids(experiment, field, mode), {
    paths: pathsForBenchmark(mode),
    sampleCount: mode === 'split' ? benchmarkProtocol.split_sample_count : benchmarkProtocol.sample_count,
    tileLoads: benchmarkGridSet.value === 'boundary',
  });
  updateBenchmarkDownload();
}

function showBenchmark() {
  const mode = selectedBenchmarkMode();
  const report = renderBenchmarkSelection();
  benchStatus.textContent = report
    ? `${minerals[mineral.value].name} · ${report.size}³ grid · ${report.lastMeasured} measured`
    : mode === 'split' ? 'Compare direct, tiled, and split dispatch on a pre-grown chamber.'
    : 'Run the benchmark to compare this device’s results.';
}

function renderBenchmarkSelection() {
  const mode = selectedBenchmarkMode();
  const report = benchmarkReports.get(benchmarkKey(mineral.value, mode, grid.value));
  if (report) {
    renderBenchmark(report, pathsForBenchmark(mode));
  } else {
    el('results').hidden = true;
    el('bench-reports').replaceChildren();
  }
  showBenchmarkScaling();
  return report;
}

function reportCard(field, { samples: results, pipeline, boundaryPipeline, partition, workgroups }, workload, longest, paths) {
  const card = el('bench-report-template').content.firstElementChild.cloneNode(true);
  card.dataset.field = field;
  card.querySelector('h4').textContent = benchmarkFields[field];
  card.querySelector('.bench-step').textContent = `Step ${field === 'grown' ? benchmarkProtocol.grown_steps : 0}`;
  const list = card.querySelector('.rows');
  renderPipelinePreparation(card.querySelector('.bench-pipeline'), pipeline);
  renderPipelinePreparation(card.querySelector('.bench-boundary-pipeline'), boundaryPipeline);
  renderSplitValidation(card.querySelector('.bench-split-validation'), partition);
  for (const [i, result] of results.entries()) {
    const row = document.createElement('div');
    row.className = 'row';
    row.dataset.path = paths[i].id;
    const label = document.createElement('span');
    label.textContent = paths[i].label;
    const track = document.createElement('div');
    track.className = 'track';
    track.setAttribute('aria-hidden', 'true');
    const bar = document.createElement('span');
    bar.style.width = `${longest ? 100 * result.median_ms / longest : 0}%`;
    track.append(bar);
    const time = document.createElement('output');
    time.value = `${result.median_ms.toFixed(2)} ms`;
    const details = document.createElement('small');
    const speed = result.median_ms ? `${(workload / result.median_ms / 1000).toFixed(1)} M voxels/s` : 'Below timer resolution';
    const workgroup = paths[i].id === 'gpu-split'
      ? (partition.boundary_groups ? `${workgroups[1]} interior · ${workgroups[i]} boundary · ` : `${workgroups[1]} tiled group · `)
      : workgroups[i] ? `${workgroups[i]} group · ` : '';
    details.textContent = `${workgroup}${speed} · range ${result.min_ms.toFixed(2)}–${result.max_ms.toFixed(2)} ms` +
      (result.pass_ms == null ? '' : ` · GPU pass ${result.pass_ms.toFixed(2)} ms`);
    row.append(label, track, time, details);
    list.append(row);
  }
  const passed = results.every(result => result.valid);
  const error = Math.max(...results.map(result => result.max_error));
  const drift = Math.max(...results.map(result => Math.abs(result.salt_drift)));
  const validation = card.querySelector('.validation');
  validation.textContent = `${passed ? 'Validation passed' : 'Validation failed'} · max CPU–GPU difference ${error.toExponential(2)} · max relative inventory drift ${drift.toExponential(2)}`;
  validation.classList.toggle('failed', !passed);
  return card;
}

function renderBenchmark({ size, fields }, paths) {
  const workload = size ** 3 * benchmarkProtocol.steps;
  const longest = Math.max(...Object.values(fields).flatMap(({ samples }) => samples.map(result => result.median_ms)));
  const cards = Object.keys(benchmarkFields)
    .filter(field => fields[field])
    .map(field => reportCard(field, fields[field], workload, longest, paths));
  el('workload').textContent = `${format.format(workload)} voxel updates per sample`;
  el('bench-reports').replaceChildren(...cards);
  el('results').hidden = false;
}

async function analyze(label, work) {
  const active = lab;
  activity = label;
  resetPlaybackRates();
  updateControls();
  status();
  try {
    await frameWork;
    await sampleWork;
    await attachmentWork;
    if (lab !== active) throw new Error('The graphics device disconnected.');
    await new Promise(resolve => setTimeout(resolve, 45));
    await work(active);
  } finally {
    activity = undefined;
    resetPlaybackRates();
    updateControls();
    status();
  }
}

runXSlab.addEventListener('click', async () => {
  if (runXSlab.disabled) return;
  latestXSlab = undefined;
  xSlabResults.hidden = true;
  xSlabStatus.textContent = 'Preparing the fixed field and timing five GPU paths…';
  try {
    await analyze('Measuring X slab widths', async active => {
      const result = await measureXSlabWidths(active, benchmarkProtocol, benchmarkSeedLevels('halite-beryl'));
      if (active !== lab) throw new Error('The graphics device disconnected.');
      renderXSlabTimings(xSlabResults, result);
      latestXSlab = result;
      xSlabResults.hidden = false;
      xSlabStatus.textContent = 'Five paths validated. All three splits covered the grid and matched full tiling byte for byte.';
    });
  } catch (error) {
    xSlabStatus.textContent = `The X slab benchmark stopped. ${error}`;
  }
});

downloadXSlab.addEventListener('click', () => {
  if (latestXSlab) downloadJson(xSlabReportName, latestXSlab);
});

async function measureBenchmark(active, size, experiment, field, mode) {
  const split = mode === 'split';
  const report = split ? await active.benchmark_chamber_split(size)
    : await active.benchmark_with_pipeline_timing(size, experiment, field === 'grown');
  const results = report.measurements();
  try {
    const samples = results.map(result => {
      const { median_ms, min_ms, max_ms, pass_ms, min_pass_ms, max_pass_ms, max_error, salt_drift, valid } = result;
      return { median_ms, min_ms, max_ms, pass_ms, min_pass_ms, max_pass_ms, max_error, salt_drift, valid };
    });
    return {
      samples,
      pipeline: {
        host_time_ms: report.tiled_preparation_ms,
        reused: report.tiled_pipeline_reused,
      },
      workgroups: split ? [active.direct_workgroup(), active.tiled_workgroup(), report.boundary_workgroup()]
        : [null, active.direct_workgroup(), active.tiled_workgroup()],
      ...(split && {
        boundaryPipeline: { host_time_ms: report.boundary_preparation_ms, reused: report.boundary_pipeline_reused },
        partition: {
          coverage_validated: true,
          interior_groups: Array.from(report.interior_groups()),
          boundary_groups: report.boundary_groups,
          boundary_voxels: report.boundary_voxels,
          max_split_to_tiled_error: report.split_to_tiled_error,
          split_matches_tiled_bytes: report.split_matches_tiled,
        },
      }),
      measuredAt: new Date().toISOString(),
    };
  } finally {
    results.forEach(result => result.free());
    report.free();
  }
}

function profileTiming({ median, min, max }, unit) {
  return `${median.toFixed(2)} ${unit} · ${min.toFixed(2)}–${max.toFixed(2)} ${unit}`;
}

function showProfileRun(run, layoutName) {
  const result = el('live-profile-results');
  const { workload, runtime, timing, validation, measurements } = run;
  const paths = result.querySelectorAll('[data-live-profile-path]');
  measurements.forEach((report, i) => {
    const path = paths[i];
    path.querySelector('[data-wall]').textContent = profileTiming(report.submit_to_readback_ms, 'ms');
    const gpu = path.querySelector('[data-gpu]');
    gpu.hidden = report.gpu_compute_span_us === null;
    if (!gpu.hidden) gpu.querySelector('dd').textContent = profileTiming(report.gpu_compute_span_us, 'µs');
    path.querySelector('[data-flow-error]').textContent = report.max_absolute_flow_error.toExponential(3);
  });
  const { name, backend } = runtime.adapter;
  el('live-profile-field').textContent = `${workload.grid_edge}³ halite · ${layoutName} · Step ${format.format(workload.step)} · ${name ?? 'GPU adapter'} · ${backend}`;
  const fingerprint = el('live-profile-fingerprint');
  fingerprint.hidden = run.field_sha256 === null;
  fingerprint.querySelector('code').textContent = run.field_sha256 ?? '';
  el('live-profile-no-timestamps').hidden = measurements[0].gpu_compute_span_us !== null;
  el('live-profile-status').textContent = `${timing.measured_samples_per_path} timed samples per path. All ${validation.exact_attachment_layers} counts matched exactly and all ${validation.signed_flow_interfaces} flow totals passed scalar validation. Both walls had zero flow.`;
  result.hidden = false;
}

function showSavedPairedProfile() {
  updateRestoreControls();
  if (!savedProfileRun) {
    pairedProfileComparison.hidden = true;
    return;
  }
  const comparison = comparePairedProfileFiles(savedProfileRun, completedProfileRun);
  renderPairedProfileComparison(pairedProfileComparison, savedProfileRun, completedProfileRun, comparison);
}

function setSavedProfileRun(run) {
  savedProfileRun = run;
  pairedProfileFileStatus.hidden = true;
  showRestoreStatus('');
  showSavedPairedProfile();
}

async function mountProfileReplay() {
  if (pageOptions.get('replay') !== 'halite-profiles') return;
  profileReplayPanel.hidden = false;
  el('paired-profile-benchmark').open = true;
  if (location.hash === '#profile-replay') profileReplayPanel.scrollIntoView({ block: 'start', behavior: 'instant' });
  profileReplayStatus.textContent = 'Loading the saved GeForce run…';
  const readId = profileFileReadId;
  try {
    const response = await fetch(new URL('./paired-profile-study-data.json', import.meta.url));
    if (!response.ok) throw new Error('Profile archive unavailable.');
    archivedProfileReplay = selectPairedProfileReplay(await response.json());
    if (readId === profileFileReadId) setSavedProfileRun(archivedProfileReplay);
    else updateRestoreControls();
    profileReplayStatus.textContent = '';
  } catch {
    profileReplayStatus.textContent = 'Could not load the saved run. Reload to try again.';
  }
}

function fitsRangeControl(input, value, min = input.min) {
  const check = input.cloneNode();
  check.min = min;
  check.value = String(value);
  return Number(check.value) === value;
}

function savedFieldRestoreProblem(workload) {
  if (!lab) return 'Restoring a saved field requires live WebGPU.';
  if (
    !fitsRangeControl(salt, workload.initial_dissolved_level, haliteMinimumDissolved) ||
    !fitsRangeControl(rotation, workload.rotation_degrees)
  ) {
    return 'The saved dissolved level or rotation falls outside the live halite controls.';
  }
}

function updateRestoreControls() {
  const restoring = Boolean(savedFieldRestore);
  const busy = Boolean(activity || playbackCapture || savedFieldRestore);
  const workload = savedProfileRun?.workload;
  const problem = workload && savedFieldRestoreProblem(workload);
  restorePairedProfile.disabled = !workload || busy || Boolean(problem);
  runProfileReplay.disabled = !lab || !archivedProfileReplay || busy;
  clearPairedProfile.disabled = loadPairedProfile.disabled = restoring || Boolean(playbackCapture);
  const hint = el('paired-restore-hint');
  const resize = workload && workload.grid_edge !== haliteGridEdge;
  hint.textContent = problem ?? (resize ? `Restore will switch Halite to ${workload.grid_edge}³.` : '');
  hint.hidden = !hint.textContent;
}

function showRestoreStatus(message) {
  const status = el('paired-restore-status');
  status.textContent = message;
  status.hidden = !message;
}

function applySavedField(workload) {
  if (mineral.value !== 'halite') Object.assign(camera, minerals.halite.camera);
  mineral.value = 'halite';
  layout.value = layouts.halite = workload.seed_layout;
  updateMaterial();
  salt.value = String(workload.initial_dissolved_level);
  rotation.value = String(workload.rotation_degrees);
  resetSettings();
  updateLabels();
  showBenchmark();
}

async function seedSavedHalite(active, workload) {
  const settings = [workload.initial_dissolved_level, workload.rotation_degrees, workload.seed_layout,
    'halite', Number(calciteLevel.value), Number(fluoriteLevel.value)];
  if (workload.grid_edge !== haliteGridEdge) {
    await active.set_halite_grid(workload.grid_edge, ...settings.slice(0, 3));
  } else {
    active.reset(...settings);
  }
  applySavedField(workload);
  startFreshField(active, settings);
  warmStart = false;
}

async function advanceHalite(active, target, shouldContinue, reportProgress) {
  try {
    while (stepCount < target && (shouldContinue?.() ?? true)) {
      const steps = Math.min(restoreBatchSteps, target - stepCount);
      await active.advance_halite(steps);
      stepCount += steps;
      reportProgress?.(stepCount);
      status();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  } catch (error) {
    // The last submission may have changed the field before reporting an error.
    reset = true;
    throw error;
  }
}

async function restoreSavedPairedProfile() {
  if (restorePairedProfile.disabled) return false;
  const workload = savedProfileRun.workload;
  const task = savedFieldRestore = { cancelled: false };
  profileFileReadId++;
  growing = false;
  const work = el('paired-restore-work');
  const progress = el('paired-restore-progress');
  const stepLabel = el('paired-restore-step');
  const target = format.format(workload.step);
  progress.max = workload.step || 1;
  progress.value = 0;
  stepLabel.textContent = `0 / ${target} steps`;
  cancelPairedRestore.disabled = false;
  work.hidden = false;
  showRestoreStatus('Restoring the saved halite field…');
  let restored = false;
  try {
    await analyze('Restoring field', async active => {
      if (task.cancelled) {
        showRestoreStatus('Restore cancelled before reseeding.');
        return;
      }
      await seedSavedHalite(active, workload);
      await advanceHalite(active, workload.step, () => !task.cancelled, completed => {
        progress.value = completed;
        stepLabel.textContent = `${format.format(completed)} / ${target} steps`;
      });
      restored = stepCount === workload.step;
      showRestoreStatus(restored
        ? `Restored halite at step ${target}. Run the profile benchmark to compare.`
        : `Restore cancelled. The chamber is paused at step ${format.format(stepCount)}.`);
    });
  } catch (error) {
    showRestoreStatus(`Restore stopped. ${error}`);
  } finally {
    savedFieldRestore = undefined;
    work.hidden = true;
    updateRestoreControls();
  }
  return restored && !task.cancelled;
}

restorePairedProfile.addEventListener('click', restoreSavedPairedProfile);

cancelPairedRestore.addEventListener('click', () => {
  if (!savedFieldRestore) return;
  savedFieldRestore.cancelled = true;
  cancelPairedRestore.disabled = true;
  showRestoreStatus('Stopping after the current batch…');
});

runResidentChart.addEventListener('click', async () => {
  if (runResidentChart.disabled) return;
  growing = false;
  residentChart.begin();
  try {
    await analyze('Measuring profile charts', async active => {
      if (reset) resetField(active);
      await residentChart.compare(active, stepCount, appliedFieldSettings);
    });
  } catch (error) {
    residentChart.showError(error);
  }
});

async function measurePairedProfiles() {
  if (runProfileBenchmark.disabled) return false;
  const message = el('live-profile-status');
  showRestoreStatus('');
  el('live-profile-results').hidden = true;
  completedProfileRun = undefined;
  showSavedPairedProfile();
  downloadProfileBenchmark.disabled = true;
  message.textContent = 'Measuring both paths…';
  growing = false;
  try {
    await analyze('Measuring profiles', async active => {
      if (reset) resetField(active);
      const [initialDissolvedLevel, rotationDegrees, seedLayout] = appliedFieldSettings;
      const layoutName = Array.from(layout.options).find(option => option.value === seedLayout).textContent;
      const step = stepCount;
      const measurements = await active.benchmark_paired_profiles(rotationDegrees);
      let adapter;
      let run;
      try {
        adapter = active.paired_profile_adapter();
        run = createPairedProfileFile({
          gridEdge: active.grid_edge(), seedLayout, step, initialDissolvedLevel, rotationDegrees,
          adapter, measurements, measuredAt: new Date().toISOString(),
        });
      } finally {
        adapter?.free();
        measurements.forEach(report => report.free());
      }
      showProfileRun(run, layoutName);
      completedProfileRun = run;
      downloadProfileBenchmark.disabled = false;
      showSavedPairedProfile();
    });
  } catch (error) {
    message.textContent = `Profile benchmark stopped. ${error}`;
  }
  return Boolean(completedProfileRun);
}

runProfileBenchmark.addEventListener('click', measurePairedProfiles);

runProfileReplay.addEventListener('click', async () => {
  if (runProfileReplay.disabled) return;
  setSavedProfileRun(archivedProfileReplay);
  profileReplayStatus.textContent = 'Restoring the archived field…';
  if (!await restoreSavedPairedProfile()) {
    profileReplayStatus.textContent = el('paired-restore-status').textContent;
    return;
  }
  profileReplayStatus.textContent = 'Timing both profile paths…';
  const measured = await measurePairedProfiles();
  profileReplayStatus.textContent = measured ? '' : el('live-profile-status').textContent || 'The live benchmark is unavailable.';
  if (measured) el('paired-comparison-title').focus();
});

downloadProfileBenchmark.addEventListener('click', () => {
  if (!completedProfileRun || downloadProfileBenchmark.disabled) return;
  const { grid_edge, seed_layout, step } = completedProfileRun.workload;
  downloadJson(`pattern-engine-paired-profiles-${grid_edge}-${seed_layout}-step-${step}.json`, completedProfileRun);
});

loadPairedProfile.addEventListener('click', () => {
  if (!loadPairedProfile.disabled) pairedProfileFile.click();
});
pairedProfileFile.addEventListener('change', async () => {
  const [file] = pairedProfileFile.files;
  pairedProfileFile.value = '';
  if (!file || loadPairedProfile.disabled) return;
  const readId = ++profileFileReadId;
  try {
    const text = await file.text();
    if (readId !== profileFileReadId) return;
    setSavedProfileRun(parsePairedProfileFile(text));
    pairedProfileComparison.scrollIntoView({ block: 'nearest' });
  } catch (error) {
    if (readId !== profileFileReadId) return;
    pairedProfileFileStatus.textContent = error.message;
    pairedProfileFileStatus.hidden = false;
  }
});

clearPairedProfile.addEventListener('click', () => {
  if (clearPairedProfile.disabled) return;
  profileFileReadId++;
  setSavedProfileRun(undefined);
  loadPairedProfile.focus();
});

function cacheBenchmark(size, experiment, field, mode, measurement) {
  const key = benchmarkKey(experiment, mode, size);
  const report = benchmarkReports.get(key) ?? {
    size,
    fields: {},
  };
  report.fields[field] = measurement;
  report.lastMeasured = benchmarkFields[field];
  benchmarkReports.set(key, report);
  showSavedBenchmark();
}

run.addEventListener('click', async () => {
  if (run.disabled) return;
  const size = Number(grid.value);
  const experiment = mineral.value;
  const mode = selectedBenchmarkMode();
  const field = selectedBenchmarkField(mode);
  showBenchmark();
  benchStatus.textContent = field === 'grown'
    ? `Preparing and measuring the pre-grown field on ${size}³ voxels…`
    : `Measuring the fresh field on ${size}³ voxels…`;
  try {
    await analyze('Measuring solver', async active => {
      const measurement = await measureBenchmark(active, size, experiment, field, mode);
      cacheBenchmark(size, experiment, field, mode, measurement);
      showBenchmark();
    });
  } catch (error) {
    benchStatus.textContent = `The benchmark stopped. ${error}`;
  }
});

runSweep.addEventListener('click', async () => {
  if (runSweep.disabled) return;
  const experiment = mineral.value;
  const mode = selectedBenchmarkMode();
  const field = selectedBenchmarkField(mode);
  const workload = benchmarkWorkload(experiment, field, mode);
  const { edges: sizes } = benchmarkGridSets[benchmarkGridSet.value];
  const failed = [];
  let validated = 0;
  let current;
  let outcome = 'Sweep complete.';
  let reason = '';

  try {
    await analyze('Measuring scaling', async active => {
      const measuring = field === 'grown' ? 'Preparing and measuring' : 'Measuring';
      for (const [i, size] of sizes.entries()) {
        current = size;
        benchStatus.textContent = `${workload} · ${measuring} ${size}³ (${i + 1} of ${sizes.length})…`;
        const measurement = await measureBenchmark(active, size, experiment, field, mode);
        if (measurement.samples.every(result => result.valid)) {
          cacheBenchmark(size, experiment, field, mode, measurement);
          validated += 1;
          renderBenchmarkSelection();
        } else {
          failed.push(`${size}³`);
        }
      }
    });
  } catch (error) {
    const at = current === undefined ? '' : ` at ${current}³`;
    outcome = `Sweep stopped${at}.`;
    reason = ` ${error}`;
  }
  const validation = failed.length ? ` Validation failed at ${failed.join(', ')}.` : '';
  benchStatus.textContent = `${workload} · ${outcome} ${validated} of ${sizes.length} grids validated.${validation}${reason}`;
});

function currentBenchmarkFile(experiment, field, mode, edges) {
  const values = benchmarkSeedLevels(experiment);
  return createBenchmarkFile({
    experiment, field, mode, values,
    adapter: lab.adapter(),
    protocol: benchmarkProtocol,
    grids: benchmarkGrids(experiment, field, mode, edges),
  });
}

function showSavedBenchmark() {
  if (!savedBenchmark || !lab) {
    benchmarkComparison.hidden = true;
    return;
  }
  const { experiment, starting_field: field } = savedBenchmark.workload;
  const mode = benchmarkMode(savedBenchmark);
  const workload = benchmarkWorkload(experiment, field, mode);
  const comparison = compareBenchmarkFiles(savedBenchmark, currentBenchmarkFile(experiment, field, mode, benchmarkEdges));
  renderBenchmarkComparison(benchmarkComparison, savedBenchmark, workload, comparison);
}

downloadBenchmark.addEventListener('click', () => {
  if (downloadBenchmark.disabled) return;
  const experiment = mineral.value;
  const mode = selectedBenchmarkMode();
  const field = selectedBenchmarkField(mode);
  const boundary = benchmarkGridSet.value === 'boundary' ? '-boundary' : '';
  const dispatch = mode === 'split' ? '-split' : '';
  downloadJson(`pattern-engine-${experiment}-${field}${boundary}${dispatch}-benchmark.json`, currentBenchmarkFile(experiment, field, mode));
});

function showBenchmarkFileStatus(message) {
  benchmarkFileStatus.hidden = !message;
  benchmarkFileStatus.textContent = message;
}

loadBenchmark.addEventListener('click', () => benchmarkFileInput.click());
benchmarkFileInput.addEventListener('change', async () => {
  const [file] = benchmarkFileInput.files;
  benchmarkFileInput.value = '';
  if (!file || loadBenchmark.disabled) return;
  try {
    await analyze('Reading benchmark file', async () => {
      if (file.size > 1024 * 1024) throw new Error('Benchmark files must be 1 MiB or smaller.');
      savedBenchmark = parseBenchmarkFile(await file.text());
      showBenchmarkFileStatus('');
      showSavedBenchmark();
      benchmarkComparison.scrollIntoView({ block: 'start' });
    });
  } catch (error) {
    showBenchmarkFileStatus(error instanceof Error ? error.message : String(error));
  }
});

clearBenchmark.addEventListener('click', () => {
  savedBenchmark = undefined;
  showSavedBenchmark();
  showBenchmarkFileStatus('');
  loadBenchmark.focus();
});

function renderComparison(result, name) {
  const { alone, paired, salt_drift: drift } = result;
  const matter = mineral.value === 'halite' ? 'salt' : 'material';
  let summary = `Neither trial added solid ${matter}`;
  if (alone > 1e-6) {
    const change = 100 * (paired / alone - 1);
    summary = Math.abs(change) < 0.005
      ? 'Both trials gained about the same amount'
      : `${Math.abs(change).toFixed(2)}% ${change < 0 ? 'less' : 'more'} gained with a neighbor`;
  } else if (paired > 1e-6) {
    summary = `Only the paired trial gained solid ${matter}`;
  }
  el('comparison-title').textContent = summary;
  el('comparison-layout').textContent = name;
  el('alone-gain').textContent = format.format(Number(alone.toFixed(2)));
  el('paired-gain').textContent = format.format(Number(paired.toFixed(2)));
  el('competition-drift').textContent = `${matter === 'salt' ? 'Salt' : 'Material'} balance passed · max relative drift ${drift.toExponential(2)}`;
  el('competition-results').hidden = false;
}

function solidGainChange(alone, shared) {
  if (alone <= 1e-6) return shared > 1e-6 ? 'Only the shared trial gained solid' : 'No solid gained in either trial';
  const change = 100 * (shared / alone - 1);
  if (Math.abs(change) < 0.005) return 'Both trials gained about the same amount';
  return `${Math.abs(change).toFixed(2)}% ${change < 0 ? 'less' : 'more'} in the shared trial`;
}

function renderSharedTrials(results, settings) {
  clearSampling();
  trialSettings = settings;
  const cards = sharedPhases().map((phase, i) => {
    const [alone, shared, aloneDrift, sharedDrift] = results.subarray(4 * i, 4 * i + 4);
    const card = el('shared-trial-template').content.firstElementChild.cloneNode(true);
    const name = minerals[phase].name;
    card.dataset.mineral = phase;
    if (phase === 'calcite') card.classList.add('cool');
    if (i === 2) card.classList.add('violet');
    card.querySelector('h4').textContent = name;
    card.querySelector('.trial-change').textContent = solidGainChange(alone, shared);
    const maxGain = Math.max(alone, shared);
    for (const [run, gain, drift] of [['alone', alone, aloneDrift], ['shared', shared, sharedDrift]]) {
      const row = card.querySelector(`[data-run="${run}"]`);
      row.querySelector('output').value = amounts.format(gain);
      row.querySelector('.trial-meter span').style.width = `${maxGain ? 100 * gain / maxGain : 0}%`;
      row.querySelector('small').textContent = `Drift ${Math.abs(drift).toExponential(2)}`;
    }
    const viewCutaway = field => {
      trialView.value = field;
      channel.value = String(i + 1);
      showTrial(true);
      canvas.focus({ preventScroll: true });
      view.scrollIntoView({ block: 'center' });
    };
    const [inspect, map] = card.querySelectorAll('.inspect-trial');
    inspect.setAttribute('aria-label', `Inspect dissolved ${name.toLowerCase()} cutaway`);
    map.setAttribute('aria-label', `Map dissolved ${name.toLowerCase()} concentration difference`);
    inspect.addEventListener('click', () => viewCutaway('0'));
    map.addEventListener('click', () => viewCutaway('difference'));
    return card;
  });
  el('shared-trial-rows').replaceChildren(...cards);
  el('shared-trials').hidden = el('trial-view-control').hidden = false;
}

function runMatchedTrials(active, trial) {
  const { halite, calcite, beryl, fluorite = 0 } = trial.initial_dissolved_levels;
  return active.compare_shared_growth(halite, trial.rotation_degrees, trial.preset, calcite ?? beryl, fluorite);
}

compareShared.addEventListener('click', async () => {
  if (compareShared.disabled) return;
  const [halite, angle, , experiment, second, fluorite] = experimentParameters();
  const phases = sharedPhases();
  const dissolved = [halite, second, fluorite];
  const settings = {
    preset: experiment,
    grid_edge: trialGridEdge,
    steps: trialSteps,
    rotation_degrees: angle,
    initial_dissolved_levels: Object.fromEntries(phases.map((phase, i) => [phase, dissolved[i]])),
    solver: 'direct-webgpu',
  };
  sharedTrialStatus.textContent = `Running the shared chamber and ${phases.length} isolated controls…`;
  try {
    await analyze('Comparing minerals', async active => {
      if (reset) resetField(active);
      const results = await runMatchedTrials(active, settings);
      renderSharedTrials(results, settings);
      sharedTrialStatus.textContent = 'Material balances passed for all trials.';
      dirty = true;
    });
  } catch (error) {
    sharedTrialStatus.textContent = `The mineral comparison stopped. ${error}`;
  }
});

function showReplayStatus(message) {
  replayStatus.textContent = message;
  replayStatus.hidden = !message;
}

function applyReplaySettings({ trial, sliceY }) {
  mineral.value = trial.preset;
  layout.value = layouts[trial.preset];
  Object.assign(camera, minerals[trial.preset].camera);
  updateMaterial();
  const levels = trial.initial_dissolved_levels;
  salt.value = String(levels.halite);
  if (haliteBeryl()) berylLevel.value = String(levels.beryl);
  else calciteLevel.value = String(levels.calcite);
  if (levels.fluorite !== undefined) fluoriteLevel.value = String(levels.fluorite);
  rotation.value = String(trial.rotation_degrees);
  slice.value = String(Math.round(sliceY * 100));
  resetSettings();
  updateLabels();
  showBenchmark();
}

function projectSlicePoint({ x, z }, y) {
  // Invert the viewer's camera ray for a point in chamber coordinates.
  const along = x * Math.sin(camera.yaw) + z * Math.cos(camera.yaw);
  const side = x * Math.cos(camera.yaw) - z * Math.sin(camera.yaw);
  const depth = camera.distance - (along * Math.cos(camera.pitch) + y * Math.sin(camera.pitch));
  const up = y * Math.cos(camera.pitch) - along * Math.sin(camera.pitch);
  return { x: 0.5 + side * canvas.height / (depth * canvas.width), y: 0.5 - up / depth };
}

async function replayProfile(active, saved) {
  const { trial, channel: mineralIndex, sliceY, start, end } = saved;
  applyReplaySettings(saved);
  resetField(active);
  showReplayStatus('Running the saved chamber trials…');
  const trials = await runMatchedTrials(active, trial);
  const values = await active.profile_difference(start.x, start.z, end.x, end.z, mineralIndex, sliceY);
  const errors = profileErrors(saved.samples, values);

  renderSharedTrials(trials, trial);
  sharedTrialStatus.textContent = 'Material balances passed for all trials.';
  // A raised, wider view keeps the entire slice visible on narrow canvases.
  Object.assign(camera, { yaw: 0, pitch: 1.23, distance: 3.6 });
  channel.value = String(mineralIndex);
  trialView.value = 'difference';
  setSamplingTool(true);
  showTrial(true);
  sizeCanvas();
  showLineProfile(line, {
    trial, mineral: saved.mineral, sliceY, values,
    start: { ...start, selection: projectSlicePoint(start, sliceY) },
    end: { ...end, selection: projectSlicePoint(end, sliceY) },
  });
  for (const [series, error] of Object.entries(errors)) {
    el(`replay-${series}`).textContent = error === 0 ? '0' : error.toExponential(3);
  }
  el('replay-differences').hidden = false;
  const exact = Object.values(errors).every(error => error === 0);
  showReplayStatus(exact ? `Replay matched all ${profileSampleCount} saved samples exactly.` : 'Replay complete. See the maximum errors below the chart.');
  view.scrollIntoView({ block: 'center' });
}

replayButton.addEventListener('click', () => profileFile.click());
profileFile.addEventListener('change', async () => {
  const [file] = profileFile.files;
  profileFile.value = '';
  if (!file || replayButton.disabled) return;
  try {
    await analyze('Replaying profile', async active => {
      showReplayStatus('Reading the saved profile…');
      if (file.size > 1024 * 1024) throw new Error('Line profile files must be 1 MiB or smaller.');
      const saved = parseProfile(await file.text(), {
        gridEdge: trialGridEdge, steps: trialSteps, sampleCount: profileSampleCount,
      });
      await replayProfile(active, saved);
    });
  } catch (error) {
    showReplayStatus(error instanceof Error ? error.message : String(error));
  }
});

compare.addEventListener('click', async () => {
  if (compare.disabled) return;
  if (sharedChamber()) {
    const message = el('competition-status');
    el('inventory-results').hidden = true;
    message.hidden = false;
    message.textContent = 'Reading the live GPU field…';
    try {
      await analyze('Checking inventories', async active => {
        if (reset) resetField(active);
        const readback = await active.mixed_inventory();
        const phases = sharedPhases();
        const drifts = [];
        for (const [i, name] of phases.entries()) {
          const [dissolved, solid, gain, drift] = readback.subarray(4 * i, 4 * i + 4);
          el(`${name}-dissolved`).textContent = amounts.format(dissolved);
          el(`${name}-solid`).textContent = amounts.format(solid);
          el(`${name}-gain`).textContent = `${amounts.format(gain)} added since restart`;
          drifts.push(`${name} ${Math.abs(drift).toExponential(2)}`);
        }
        el('inventory-title').textContent = `Live step ${format.format(stepCount)}`;
        el('inventory-drift').textContent = `Balance passed · ${drifts.join(' · ')} relative drift`;
        el('inventory-results').hidden = false;
        message.textContent = 'Each balance compares dissolved plus solid material with the amount at restart.';
      });
    } catch (error) {
      message.textContent = `The inventory check stopped. ${error}`;
    }
    return;
  }
  const name = `${minerals[mineral.value].name} · ${layout.selectedOptions[0].text}`;
  const params = [Number(salt.value), Number(rotation.value), layout.value, mineral.value];
  const message = el('competition-status');
  el('competition-results').hidden = true;
  message.textContent = 'Running isolated and paired trials…';
  try {
    await analyze('Comparing growth', async active => {
      const result = await active.compare_growth(...params);
      try {
        renderComparison(result, name);
        message.textContent = 'Both trials used the same starting dissolved level, rotation, and left seed position.';
      } finally {
        result.free();
      }
    });
  } catch (error) {
    message.textContent = `The comparison stopped. ${error}`;
  }
});

updateMaterial();
if (guidedChamber) {
  channel.value = '3';
  setCut(true);
}
updateLabels();
selectBenchmarkGridSet();

async function start() {
  if (!navigator.gpu) { unavailable(); return; }
  try {
    sizeCanvas();
    const engine = await import('./pkg/pattern_engine.js');
    await engine.default();
    calciteNormals = engine.calcite_facet_normals();
    trialSteps = engine.shared_trial_steps();
    profileSampleCount = engine.profile_sample_count();
    const protocol = engine.benchmark_protocol();
    try {
      const { steps, grown_steps, sample_count, split_sample_count, rotation_degrees, field_tolerance, inventory_tolerance } = protocol;
      benchmarkProtocol = { steps, grown_steps, sample_count, split_sample_count, rotation_degrees, field_tolerance, inventory_tolerance };
    } finally {
      protocol.free();
    }
    benchmarkSeedLevels = engine.benchmark_seed_levels;
    updateMaterial();
    const settings = experimentParameters();
    lab = await engine.create_lab(canvas, ...settings, globalThis.profileBenchmarkGridEdge);
    appliedFieldSettings = settings;
    trialGridEdge = lab.grid_edge();
    syncLiveGrid(lab);
    el('adapter').textContent = `${lab.adapter()} · Rust/WebAssembly`;
    xSlabStatus.textContent = 'Run the step-120 comparison on your WebGPU adapter.';
    updateControls();
    showBenchmarkScaling();
    requestAnimationFrame(updateFrame);
  } catch (error) {
    unavailable(error, 'The live solver could not start. Check that the WebAssembly build and WebGPU are available.');
  }
}

mountBatchReplay();
mountProfileReplay();
start();
