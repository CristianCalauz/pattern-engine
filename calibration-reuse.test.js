import {
  accumulateReuse,
  recipeReuseRecipes,
  recipeReuseSchedule,
  reuseCycleCount,
  reuseGridOrder,
  reusePolicyOrder,
  scoreRecipeReuseRun,
  scoreReuseRun,
  summarizeCalibrationReuse,
  summarizeRecipeReuse,
} from './crystal-web/calibration-reuse.js';

Deno.test('reset payback includes the probe once and accounts for later reversals', () => {
  const singleCrossing = accumulateReuse(20, [
    { direct: 30, cached: 10 },
    { direct: 10, cached: 15 },
    { direct: 20, cached: 10 },
    { direct: 10, cached: 10 },
  ]);
  if (
    singleCrossing.totals.map(({ extra }) => extra).join() !== '20,0,5,-5,-5' ||
    singleCrossing.firstPayback !== 1 || singleCrossing.sustainedPayback !== 3
  ) throw new Error('Expected payback at reset 3 after the temporary tie.');

  const stillBehind = accumulateReuse(20, [{ direct: 10, cached: 10 }]);
  if (
    stillBehind.firstPayback !== null || stillBehind.sustainedPayback !== null
  ) {
    throw new Error('Expected the initial probe cost to remain unpaid.');
  }

  const fellBehind = accumulateReuse(20, [
    { direct: 30, cached: 10 },
    { direct: 10, cached: 15 },
  ]);
  if (fellBehind.firstPayback !== 1 || fellBehind.sustainedPayback !== null) {
    throw new Error('Expected a temporary tie without sustained payback.');
  }
});

Deno.test('varied resets balance recipe position and first policy', () => {
  const schedules = [1, 2, 3, 4].map(recipeReuseSchedule);
  for (let index = 0; index < reuseCycleCount; index++) {
    const recipes = new Set(
      schedules.map((schedule) => schedule[index].recipe.id),
    );
    if (recipes.size !== recipeReuseRecipes.length) {
      throw new Error(
        'Each reset position must see all four recipes across sessions.',
      );
    }
  }
  for (const schedule of schedules) {
    for (const { id } of recipeReuseRecipes) {
      const resets = schedule.filter(({ recipe }) => recipe.id === id);
      if (
        resets.length !== 10 ||
        resets.filter(({ order }) => order[0] === 'direct').length !== 5
      ) {
        throw new Error(
          'Each recipe must start equally often with both policies.',
        );
      }
    }
  }
});

Deno.test('varied reset archive verifies recipe identity and distinct seeded fields', async () => {
  const archive = JSON.parse(
    await Deno.readTextFile(
      new URL(
        './crystal-web/calibration-recipe-reuse-data.json',
        import.meta.url,
      ),
    ),
  );
  const datasets = summarizeRecipeReuse(archive);
  if (
    datasets.some(({ recipes, comparisons }) =>
      comparisons !== 160 || recipes.some((recipe) => recipe.comparisons !== 40)
    )
  ) throw new Error('Expected 40 pairs per recipe and adapter.');

  const run = archive.adapters[0].repeats[0];
  const [grid] = run.grids;
  const substitutions = [
    [
      'unexpected recipe',
      (copy) => copy.grids[0].cycles[0].recipe_id = 'unplanned',
    ],
    [
      'distinct seeds',
      (copy) =>
        copy.grids[0].recipe_seed_sha256['36-high'] =
          grid.recipe_seed_sha256['0-low'],
    ],
  ];
  for (const [message, change] of substitutions) {
    const copy = structuredClone(run);
    change(copy);
    try {
      scoreRecipeReuseRun(copy);
    } catch (error) {
      const text = error instanceof Error ? error.message.toLowerCase() : '';
      if (text.includes(message)) continue;
      throw error;
    }
    throw new Error(`Expected the archive to reject ${message}.`);
  }
});

Deno.test('reset series balance grid and policy order at each reset', () => {
  if (
    [1, 2, 3, 4].map((repeat) => reuseGridOrder(repeat)[0]).join() !==
      '48,63,48,63'
  ) {
    throw new Error('Expected grid order to alternate across sessions.');
  }
  for (const edge of reuseGridOrder(1)) {
    for (let cycle = 1; cycle <= reuseCycleCount; cycle++) {
      const orders = [1, 2, 3, 4].map((repeat) =>
        reusePolicyOrder(repeat, edge, cycle).join()
      );
      if (
        orders.filter((order) => order === 'direct,cached').length !== 2 ||
        orders.filter((order) => order === 'cached,direct').length !== 2 ||
        reusePolicyOrder(1, edge, cycle)[0] ===
          reusePolicyOrder(1, edge, cycle + 1)[0]
      ) {
        throw new Error('Expected both policies to run first equally often.');
      }
    }
  }
});

Deno.test('the archived reset series reject a divergent cached field', async () => {
  const archive = JSON.parse(
    await Deno.readTextFile(
      new URL('./crystal-web/calibration-reuse-data.json', import.meta.url),
    ),
  );
  const grids = summarizeCalibrationReuse(archive).flatMap(({ grids }) =>
    grids
  );
  if (
    grids.length !== 4 ||
    grids.some(({ totals, comparisons }) =>
      totals.length !== reuseCycleCount + 1 ||
      comparisons !== 4 * reuseCycleCount
    )
  ) throw new Error('Expected every paired reset in the archive.');

  const run = archive.adapters[0].repeats[0];
  run.grids[0].cycles[1].cached.max_error_vs_direct = 1;
  try {
    scoreReuseRun(run);
  } catch (error) {
    if (
      error instanceof Error && error.message.includes('validated cached field')
    ) return;
    throw error;
  }
  throw new Error(
    'Expected a divergent cached field to invalidate the series.',
  );
});
