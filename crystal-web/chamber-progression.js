const panel = document.getElementById('chamber-progression');
const controls = document.getElementById('chamber-progression-steps');
const status = document.getElementById('chamber-progression-status');
const gains = document.getElementById('chamber-progression-gains');
const minerals = ['halite', 'calcite', 'fluorite'];
const output = minerals.map((mineral) =>
  document.getElementById('chamber-gain-' + mineral)
);
const views = ['surface', 'cutaway'];
const solidGain = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });

async function loadPair(stage) {
  return await Promise.all(views.map(async (view) => {
    const previous = document.getElementById('chamber-progression-' + view);
    const next = previous.cloneNode();
    next.alt = view === 'surface'
      ? `Surface view of halite, calcite, and fluorite at step ${stage.step}.`
      : `Central cutaway at step ${stage.step}, showing dissolved fluorite around the crystals.`;
    next.loading = 'eager';
    next.src = new URL(stage[view], import.meta.url);
    await next.decode();
    return { previous, next };
  }));
}

function showStage(stage) {
  panel.dataset.step = String(stage.step);
  status.textContent = stage.step ? `Step ${stage.step}` : 'Step 0 · Seeds';
  for (const [index, mineral] of minerals.entries()) {
    output[index].textContent = solidGain.format(
      stage.inventories[mineral].solid_gain,
    );
  }
  gains.hidden = false;
}

async function mountProgression() {
  const response = await fetch(
    new URL('./chamber-progression-data.json', import.meta.url),
  );
  if (!response.ok) throw new Error('Growth capture unavailable.');
  const { stages } = await response.json();
  let current = stages.find(({ step }) => step === Number(panel.dataset.step));
  if (!current) throw new Error('The displayed growth stage is missing.');
  let revision = 0;
  for (const stage of stages) {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    const text = document.createElement('span');
    radio.type = 'radio';
    radio.name = 'chamber-growth-step';
    radio.value = String(stage.step);
    radio.checked = stage === current;
    text.textContent = stage.step ? `Step ${stage.step}` : 'Seeds';
    radio.addEventListener('change', async () => {
      const selected = ++revision;
      if (stage === current) {
        showStage(stage);
        return;
      }
      status.textContent =
        `Showing step ${current.step} · loading step ${stage.step}…`;
      try {
        const pair = await loadPair(stage);
        if (selected !== revision) return;
        for (const { previous, next } of pair) previous.replaceWith(next);
        current = stage;
        showStage(stage);
      } catch {
        if (selected !== revision) return;
        controls.querySelector(`input[value="${current.step}"]`).checked = true;
        status.textContent =
          `Step ${stage.step} could not load. Showing step ${current.step}.`;
      }
    });
    label.append(radio, text);
    controls.append(label);
  }
  showStage(current);
  controls.hidden = false;
}

mountProgression().catch(() => {
  status.textContent =
    `Stage controls could not load. Showing step ${panel.dataset.step}.`;
});
