import {
  playbackSliceDetails,
  playbackTimelineRange,
} from './crystal-web/playback-timeline.js';
import { playbackSliceFrame } from './crystal-web/playback-frame-trace.js';

Deno.test('playback timeline zoom contains the selected response and stays inside the capture', () => {
  const cases = [
    [undefined, [0, 6000]],
    [{ input_ms: 130, frame_ready_ms: 170 }, [0, 500]],
    [{ input_ms: 5940, frame_ready_ms: 5970 }, [5500, 6000]],
    [{ input_ms: 900, frame_ready_ms: 1500 }, [800, 1600]],
    [{ input_ms: 2500, frame_ready_ms: null }, [2250, 2750]],
    [{ input_ms: 5400, frame_submitted_ms: 5990, frame_ready_ms: null }, [
      5210,
      6000,
    ]],
  ];
  for (const [input, expected] of cases) {
    if (playbackTimelineRange(6000, input).join() !== expected.join()) {
      throw new Error('Incorrect playback timeline window');
    }
  }
});

Deno.test('timeline counts recorded completions after input through its matching frame', () => {
  const capture = {
    growth_batches: [
      { ready_ms: 100, steps: 8 },
      { ready_ms: 140, steps: 2 },
      { ready_ms: 200, steps: 4 },
      { ready_ms: 210, steps: 8 },
    ],
    chart_updates: [100, 200, 201].map((ready_ms) => ({ ready_ms })),
  };
  const detail = playbackSliceDetails(capture, {
    input_ms: 100,
    frame_ready_ms: 200,
  });
  if (
    detail.latency !== 100 || detail.batches !== 2 || detail.steps !== 6 ||
    detail.charts !== 1 ||
    playbackSliceDetails(capture, { input_ms: 100, frame_ready_ms: null }) !==
      null
  ) {
    throw new Error(
      'Timeline completion counts include work outside the response',
    );
  }
});

Deno.test('slice frame lookup requires a unique submission and ready timestamp match', () => {
  const first = { submitted_ms: 132, ready_ms: 132, steps: 0 };
  const second = { submitted_ms: 132, ready_ms: 147, steps: 4 };
  const pending = { submitted_ms: 190, ready_ms: null, steps: 1 };
  const capture = { frame_trace: { frames: [first, second, pending] } };
  const completed = { frame_submitted_ms: 132, frame_ready_ms: 147 };
  const incomplete = { frame_submitted_ms: 190, frame_ready_ms: null };
  const found = playbackSliceFrame(capture, completed);
  if (
    found?.index !== 1 || found.frame !== second ||
    playbackSliceFrame(capture, incomplete)?.frame !== pending ||
    playbackSliceFrame(capture, {
        frame_submitted_ms: null,
        frame_ready_ms: null,
      }) !== null ||
    playbackSliceFrame({}, completed) !== null ||
    playbackSliceFrame(
        { frame_trace: { frames: [first, { ...first }] } },
        { frame_submitted_ms: 132, frame_ready_ms: 132 },
      ) !== null
  ) {
    throw new Error('A slice may only be linked to its own unambiguous frame');
  }
});
