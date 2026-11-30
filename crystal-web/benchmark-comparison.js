function time(value) {
  return value > 0 && value < 0.005 ? value.toPrecision(2) : value.toFixed(2);
}

function timingRow(label, timing) {
  const row = document.createElement('div');
  const name = document.createElement('dt');
  name.textContent = label;
  const values = document.createElement('dd');
  row.append(name, values);
  if (!timing) {
    values.className = 'comparison-unavailable';
    values.textContent = 'No paired timestamps';
    return row;
  }

  values.textContent = `${time(timing.saved)} → ${time(timing.local)} ms`;
  const change = document.createElement('dd');
  change.className = 'comparison-delta';
  const value = timing.change;
  if (value) change.dataset.direction = value > 0 ? 'slower' : 'faster';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  change.textContent = `${sign}${time(Math.abs(value))} ms`;
  row.append(change);
  return row;
}

function gridCard({ size, problem, rows }) {
  const card = document.createElement('section');
  card.className = 'scaling-grid comparison-grid';
  const heading = document.createElement('h4');
  heading.textContent = `${size}³ grid`;
  card.append(heading);
  if (problem) {
    const message = document.createElement('p');
    message.className = 'scaling-empty';
    message.textContent = problem;
    card.append(message);
    return card;
  }

  for (const solver of rows) {
    const title = document.createElement('h5');
    title.textContent = solver.label;
    card.append(title);
    if (solver.problem) {
      const message = document.createElement('p');
      message.className = 'comparison-unavailable';
      message.textContent = solver.problem;
      card.append(message);
    } else {
      const timings = document.createElement('dl');
      timings.className = 'comparison-timings';
      timings.append(timingRow('Wall time', solver.wall));
      if (solver.gpu) timings.append(timingRow('GPU pass', solver.pass));
      card.append(timings);
    }
  }
  return card;
}

export function renderBenchmarkComparison(
  section,
  benchmark,
  workload,
  { problem, grids = [] },
) {
  section.querySelector('#comparison-workload').textContent = workload;
  section.querySelector('#comparison-adapter').textContent =
    `Saved on ${benchmark.runtime.adapter}`;
  const compared =
    grids.filter((grid) => grid.rows?.some((row) => row.wall)).length;
  const awaiting = grids.some((grid) =>
    grid.problem === 'Awaiting local benchmark.'
  );
  const prompt = awaiting
    ? ' Select the saved experiment and starting field to measure more grids.'
    : '';
  section.querySelector('#comparison-coverage').textContent = problem ??
    `${compared} of ${grids.length} saved grids compared.${prompt}`;
  section.querySelector('#comparison-legend').hidden = compared === 0;
  section.querySelector('#comparison-grids').replaceChildren(
    ...grids.map(gridCard),
  );
  section.hidden = false;
}
