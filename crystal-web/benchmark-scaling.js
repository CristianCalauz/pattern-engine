const tick = new Intl.NumberFormat('en', { maximumFractionDigits: 3 });

function axisLimit(largest) {
  const scale = 10 ** Math.floor(Math.log10(largest));
  return Math.max(largest, Math.ceil(largest / scale) * scale);
}

export function createScalingChart(section, labels) {
  const gridTemplate = section.querySelector('#scaling-grid-template');
  const seriesTemplate = section.querySelector('#scaling-series-template');
  const selection = section.querySelector('#scaling-selection');
  const note = section.querySelector('#scaling-note');
  const grids = section.querySelector('#scaling-grids');
  const wallButton = section.querySelector('#scaling-wall');
  const passButton = section.querySelector('#scaling-pass');
  let passes = false;
  let reports;

  function render() {
    const measured = reports.some((report) => report.results);
    const hasPassTimes = reports.some((report) =>
      report.results?.some((result) => result.min_pass_ms != null)
    );
    if (!hasPassTimes) passes = false;
    passButton.disabled = !hasPassTimes;
    wallButton.setAttribute('aria-pressed', String(!passes));
    passButton.setAttribute('aria-pressed', String(passes));

    note.textContent = measured
      ? 'All grids share a time scale. Bars show medians and whiskers span five samples.' +
        (hasPassTimes ? '' : ' GPU pass timing is unavailable for these runs.')
      : 'Run the benchmark at a grid size to add its timings.';
    const timings = reports.map(({ results }) =>
      (results ?? []).flatMap((result, i) => {
        if (passes && result.min_pass_ms == null) return [];
        const [median, min, max] = passes
          ? [result.pass_ms, result.min_pass_ms, result.max_pass_ms]
          : [result.median_ms, result.min_ms, result.max_ms];
        return [{ i, median, min, max }];
      })
    );
    const limit = axisLimit(
      Math.max(0.02, ...timings.flatMap((rows) => rows.map((row) => row.max))),
    );
    const percent = (value) => `${100 * value / limit}%`;

    const cards = reports.map(({ size, workload, results }, index) => {
      const card = gridTemplate.content.firstElementChild.cloneNode(true);
      card.querySelector('h4').textContent = `${size}³ grid`;
      card.querySelector('.scaling-workload').textContent = `${
        tick.format(workload)
      } voxel updates`;
      const axis = card.querySelector('.scaling-axis');
      const series = card.querySelector('.scaling-series');
      const empty = card.querySelector('.scaling-empty');
      const rows = timings[index];
      axis.hidden = series.hidden = rows.length === 0;
      empty.hidden = rows.length > 0;
      if (rows.length) {
        axis.children[1].textContent = tick.format(limit / 2);
        axis.children[2].textContent = `${tick.format(limit)} ms`;
      } else {
        empty.textContent = results
          ? 'GPU pass timing unavailable'
          : 'Awaiting benchmark';
      }
      card.querySelector('.validation').hidden = !results?.some((result) =>
        !result.valid
      );

      for (const { i, median, min, max } of rows) {
        const row = seriesTemplate.content.firstElementChild.cloneNode(true);
        row.dataset.path = String(i);
        row.querySelector('.scaling-time span').textContent = labels[i];
        row.querySelector('strong').textContent = `${median.toFixed(2)} ms`;
        row.querySelector('small').textContent = `Range ${min.toFixed(2)}–${
          max.toFixed(2)
        } ms`;
        const track = row.querySelector('.scaling-track');
        track.style.setProperty('--median', percent(median));
        track.style.setProperty('--min', percent(min));
        track.style.setProperty('--range', percent(max - min));
        series.append(row);
      }
      return card;
    });
    grids.replaceChildren(...cards);
  }

  function setPasses(value) {
    if (passes === value) return;
    passes = value;
    render();
  }

  wallButton.addEventListener('click', () => setPasses(false));
  passButton.addEventListener('click', () => setPasses(true));
  return (experiment, field, next) => {
    reports = next;
    selection.textContent = `${experiment} · ${field}`;
    render();
    section.hidden = false;
  };
}
