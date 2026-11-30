export const playbackWindowMs = 2000;

export function createPlaybackRates(startedAt) {
  const events = [];

  return {
    growth(at, steps) {
      if (steps > 0) events.push({ at, steps });
    },
    chart(at) {
      events.push({ at });
    },
    read(now) {
      const since = now - playbackWindowMs;
      if (since < startedAt) return null;
      let expired = 0;
      while (expired < events.length && events[expired].at <= since) expired++;
      if (expired) events.splice(0, expired);

      let steps = 0;
      let batches = 0;
      let charts = 0;
      for (const event of events) {
        if (event.steps === undefined) {
          charts++;
        } else {
          steps += event.steps;
          batches++;
        }
      }
      const seconds = playbackWindowMs / 1000;
      return {
        steps: steps / seconds,
        batches: batches / seconds,
        charts: charts / seconds,
      };
    },
  };
}
