import { compareBurstOrders } from './burst-paired-metrics.js';
import {
  captureFileLimit,
  hasPlaybackFrameTrace,
  hasPlaybackGpuTimestamps,
  validatePlaybackCapture,
} from './playback-capture.js';

export const burstComparisonFormat = 'pattern-engine-burst-comparison';
export const burstComparisonFileLimit = 4 * captureFileLimit;
const schemaVersion = 1;

export function createBurstComparisonFile({ combinedFirst, ordinaryFirst }) {
  const captures = [combinedFirst.combined, combinedFirst.ordinary];
  if (ordinaryFirst) {
    captures.push(ordinaryFirst.ordinary, ordinaryFirst.combined);
  }
  return {
    format: burstComparisonFormat,
    schema_version: schemaVersion,
    captures,
  };
}

export function readBurstComparisonFile(file) {
  if (
    file?.format !== burstComparisonFormat ||
    file.schema_version !== schemaVersion
  ) {
    throw new Error(
      'Choose a Pattern Engine gate comparison with schema version 1.',
    );
  }
  if (
    !Array.isArray(file.captures) ||
    (file.captures.length !== 2 && file.captures.length !== 4)
  ) {
    throw new Error('A gate comparison needs two or four ordered captures.');
  }
  const captures = file.captures.map((capture, index) => {
    try {
      return validatePlaybackCapture(capture);
    } catch (error) {
      throw new Error(`Run ${index + 1}. ${error.message}`);
    }
  });
  const comparison = compareBurstOrders(captures);
  const traced = hasPlaybackFrameTrace(captures[0]);
  const timed = hasPlaybackGpuTimestamps(captures[0]);
  if (
    captures.some((capture) =>
      capture.slice_response.requested !== capture.slice_response.planned ||
      hasPlaybackFrameTrace(capture) !== traced ||
      hasPlaybackGpuTimestamps(capture) !== timed
    )
  ) {
    throw new Error(
      'A comparison needs complete burst sequences and the same trace setting in every run.',
    );
  }
  return comparison;
}
