import { parseProfile, profileErrors } from './crystal-web/profile-file.js';

const limits = { gridEdge: 64, steps: 120, sampleCount: 64 };

function fixture() {
  return {
    format: 'pattern-engine-line-profile',
    schema_version: 1,
    trial: {
      preset: 'mixed',
      solver: 'direct-webgpu',
      grid_edge: 64,
      steps: 120,
      rotation_degrees: 27,
      initial_dissolved_levels: { halite: 0, calcite: 0.29 },
    },
    profile: {
      mineral: 'calcite',
      slice_y: -0.18,
      start: { x: -0.5, z: 0 },
      end: { x: 0.5, z: 0 },
      sample_count: 64,
      difference_convention: 'shared - isolated',
    },
    units: {
      position: 'normalized chamber units',
      distance: 'chamber units',
      concentration: 'dimensionless',
    },
    samples: Array.from(
      { length: 64 },
      (_, i) => ({
        distance: i / 63,
        shared: 0.75,
        isolated: 0.5,
        difference: 0.25,
      }),
    ),
  };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function expectRejection(action, message) {
  try {
    action();
  } catch (error) {
    assert(error.message.includes(message), error.message);
    return;
  }
  throw new Error(`Expected a rejection containing ${message}`);
}

Deno.test('replay reads the original recipe and sample precision', () => {
  const doc = fixture();
  const saved = parseProfile(JSON.stringify(doc), limits);
  assert(
    saved.channel === 2 && saved.sliceY === -0.18,
    'Wrong slice or channel',
  );
  assert(
    saved.trial.initial_dissolved_levels.halite === 0,
    'A zero dissolved level was changed',
  );
  assert(
    saved.samples.length === 256 &&
      saved.samples[4] === doc.samples[1].distance,
    'Distances were changed while reading the profile',
  );
});

Deno.test('halite–beryl profiles keep beryl in the second channel', () => {
  const doc = fixture();
  doc.trial.preset = 'halite-beryl';
  doc.trial.initial_dissolved_levels = { halite: 0.61, beryl: 0.47 };
  doc.profile.mineral = 'beryl';
  const profile = parseProfile(JSON.stringify(doc), limits);
  assert(profile.channel === 2, 'Wrong beryl channel');
  assert(profile.trial.initial_dissolved_levels.beryl === 0.47, 'Wrong beryl supply');
  doc.profile.mineral = 'calcite';
  expectRejection(() => parseProfile(JSON.stringify(doc), limits), 'saved mineral');
});

Deno.test('replay rejects malformed files and unsupported trial settings', () => {
  expectRejection(() => parseProfile('{broken', limits), 'valid JSON');
  const doc = fixture();
  doc.schema_version = 2;
  expectRejection(
    () => parseProfile(JSON.stringify(doc), limits),
    'schema version 1',
  );
  doc.schema_version = 1;
  doc.trial.steps = 100;
  expectRejection(() => parseProfile(JSON.stringify(doc), limits), '120 steps');
  doc.trial.steps = 120;
  doc.trial.initial_dissolved_levels.calcite = 0.123;
  expectRejection(
    () => parseProfile(JSON.stringify(doc), limits),
    'outside the lab settings',
  );
});

Deno.test('replay rejects mismatched minerals, coincident endpoints, and incomplete rows', () => {
  const doc = fixture();
  doc.profile.mineral = 'fluorite';
  expectRejection(
    () => parseProfile(JSON.stringify(doc), limits),
    'saved mineral',
  );
  doc.profile.mineral = 'calcite';
  doc.profile.end = doc.profile.start;
  expectRejection(
    () => parseProfile(JSON.stringify(doc), limits),
    'two distinct endpoints',
  );
  doc.profile.end = { x: 0.5, z: 0 };
  delete doc.samples[8].isolated;
  expectRejection(
    () => parseProfile(JSON.stringify(doc), limits),
    'complete numeric samples',
  );
});

Deno.test('replay compares the maximum error separately for each sample field', () => {
  const saved = [0, 0.75, 0.5, 0.25, 1, 0.5, 0.25, 0.25];
  const actual = [0, 0.5, 0.625, -0.125, 0.875, 0.5, 0.25, 0.25];
  const errors = profileErrors(saved, actual);
  assert(
    errors.distance === 0.125 && errors.shared === 0.25 &&
      errors.isolated === 0.125 && errors.difference === 0.375,
    JSON.stringify(errors),
  );
});
