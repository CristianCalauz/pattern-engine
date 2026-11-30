const format = 'pattern-engine-line-profile';
const schemaVersion = 1;
const differenceConvention = 'shared - isolated';
const units = {
  position: 'normalized chamber units',
  distance: 'chamber units',
  concentration: 'dimensionless',
};
const columns = ['distance', 'shared', 'isolated', 'difference'];
const phases = new Map([
  ['mixed', ['halite', 'calcite']],
  ['chamber', ['halite', 'calcite', 'fluorite']],
]);

export function downloadProfile(
  { trial, mineral, sliceY, start, end, values },
) {
  const sampleCount = values.length / columns.length;
  const data = {
    format,
    schema_version: schemaVersion,
    trial,
    profile: {
      mineral,
      slice_y: sliceY,
      start: { x: start.x, z: start.z },
      end: { x: end.x, z: end.z },
      sample_count: sampleCount,
      difference_convention: differenceConvention,
    },
    units,
    samples: Array.from(
      { length: sampleCount },
      (_, i) =>
        Object.fromEntries(
          columns.map((key, j) => [key, values[columns.length * i + j]]),
        ),
    ),
  };
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2), '\n'], {
      type: 'application/json',
    }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = `pattern-engine-${trial.preset}-${mineral}-profile.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sliderValue(value, min, max, scale) {
  return Number.isFinite(value) && value >= min && value <= max &&
    Math.abs(value * scale - Math.round(value * scale)) <= 1e-9;
}

function onSlice(point) {
  return [point?.x, point?.z].every((value) =>
    Number.isFinite(value) && Math.abs(value) <= 1.000001
  );
}

export function parseProfile(text, { gridEdge, steps, sampleCount }) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Choose a valid JSON profile file.');
  }
  if (data?.format !== format || data.schema_version !== schemaVersion) {
    throw new Error(
      'Choose a Pattern Engine line profile with schema version 1.',
    );
  }
  const { trial, profile, samples } = data;
  const minerals = phases.get(trial?.preset);
  if (
    !minerals || trial.solver !== 'direct-webgpu' ||
    trial.grid_edge !== gridEdge || trial.steps !== steps
  ) {
    throw new Error(
      `This lab replays two- or three-mineral direct WebGPU trials at ${gridEdge}³ and ${steps} steps.`,
    );
  }
  if (
    !sliderValue(trial.rotation_degrees, 0, 45, 1) ||
    minerals.some((mineral) =>
      !sliderValue(trial.initial_dissolved_levels?.[mineral], 0, 0.90, 100)
    )
  ) {
    throw new Error(
      'The file contains a rotation or dissolved level outside the lab settings.',
    );
  }
  if (
    !minerals.includes(profile?.mineral) ||
    !sliderValue(profile.slice_y, -0.80, 0.80, 100) ||
    profile.difference_convention !== differenceConvention ||
    Object.entries(units).some(([key, value]) => data.units?.[key] !== value)
  ) {
    throw new Error(
      'The saved mineral, slice height, or measurement units are unsupported.',
    );
  }
  const { start, end } = profile;
  if (
    !onSlice(start) || !onSlice(end) ||
    Math.hypot(end.x - start.x, end.z - start.z) < 1e-5
  ) {
    throw new Error(
      'The file must contain two distinct endpoints inside the slice.',
    );
  }
  if (
    profile.sample_count !== sampleCount || !Array.isArray(samples) ||
    samples.length !== sampleCount ||
    samples.some((row) => columns.some((key) => !Number.isFinite(row?.[key])))
  ) {
    throw new Error(
      `The file must contain ${sampleCount} complete numeric samples.`,
    );
  }
  return {
    trial: {
      preset: trial.preset,
      grid_edge: gridEdge,
      steps,
      rotation_degrees: trial.rotation_degrees,
      initial_dissolved_levels: Object.fromEntries(
        minerals.map(
          (mineral) => [mineral, trial.initial_dissolved_levels[mineral]],
        ),
      ),
      solver: trial.solver,
    },
    mineral: profile.mineral,
    channel: minerals.indexOf(profile.mineral) + 1,
    sliceY: profile.slice_y,
    start: { x: start.x, z: start.z },
    end: { x: end.x, z: end.z },
    samples: samples.flatMap((row) => columns.map((key) => row[key])),
  };
}

export function profileErrors(saved, rerun) {
  if (saved.length !== rerun.length) {
    throw new Error('The replay returned a different number of samples.');
  }
  const errors = [0, 0, 0, 0];
  for (let i = 0; i < saved.length; i++) {
    const error = Math.abs(saved[i] - rerun[i]);
    if (!Number.isFinite(error)) {
      throw new Error('The replay returned an invalid sample.');
    }
    const column = i % columns.length;
    errors[column] = Math.max(errors[column], error);
  }
  return Object.fromEntries(columns.map((key, i) => [key, errors[i]]));
}
