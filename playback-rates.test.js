import {
  createPlaybackRates,
  playbackWindowMs,
} from './crystal-web/playback-rates.js';

Deno.test('playback rates count completed growth batches and charts independently', () => {
  const rates = createPlaybackRates(100);
  rates.growth(200, 2);
  rates.growth(300, 0);
  rates.chart(400);
  rates.growth(500, 8);
  rates.chart(600);
  if (rates.read(100 + playbackWindowMs - 1) !== null) {
    throw new Error('A partial window reported a rate');
  }
  const result = rates.read(100 + playbackWindowMs);
  if (result.steps !== 5 || result.batches !== 1 || result.charts !== 1) {
    throw new Error(
      'Incorrect completed work counts: ' + JSON.stringify(result),
    );
  }
});

Deno.test('the rolling window expires old completions during stalls', () => {
  const rates = createPlaybackRates(0);
  rates.growth(100, 8);
  rates.chart(101);
  rates.growth(400, 4);
  const end = 100 + playbackWindowMs;
  const result = rates.read(end);
  const idle = rates.read(end + playbackWindowMs);
  if (
    result.steps !== 2 || result.batches !== 0.5 || result.charts !== 0.5 ||
    idle.steps !== 0 || idle.batches !== 0 || idle.charts !== 0
  ) {
    throw new Error('Rolling or idle values still include expired work');
  }
});
