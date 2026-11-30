// Ranges of run medians and maximum absolute flow errors from the Chrome scaling sweep.
// Each timing lists [minimum, maximum] for the separate passes, then the fused tile and merge.
export const pairedProfileResults = {
  33: {
    'single-fresh': {
      gpuSpan: [[6.752, 7.008], [4.992, 5.376]],
      chart: [[2, 3.3], [2.1, 3.4]],
      maxError: 5.434e-8,
    },
    'single-grown': {
      gpuSpan: [[7.104, 10.272], [4.864, 5.088]],
      chart: [[2.7, 3.3], [2.7, 3.7]],
      maxError: 2.078e-7,
    },
    'pair-fresh': {
      gpuSpan: [[6.688, 6.848], [4.96, 5.024]],
      chart: [[2.8, 4], [2.5, 3.1]],
      maxError: 8.905e-9,
    },
    'pair-grown': {
      gpuSpan: [[6.656, 7.936], [4.96, 5.632]],
      chart: [[2.5, 3.1], [2.4, 3.1]],
      maxError: 2.843e-7,
    },
  },
  64: {
    'single-fresh': {
      gpuSpan: [[11.488, 12.416], [8.896, 9.152]],
      chart: [[1.9, 2.8], [1.8, 2.6]],
      maxError: 6.045e-7,
    },
    'single-grown': {
      gpuSpan: [[12.8, 16.96], [10.784, 13.088]],
      chart: [[2.9, 4.7], [2.9, 3.5]],
      maxError: 8.502e-7,
    },
    'pair-fresh': {
      gpuSpan: [[11.264, 12], [9.088, 9.152]],
      chart: [[2.5, 3.3], [2.5, 3.3]],
      maxError: 5.239e-7,
    },
    'pair-grown': {
      gpuSpan: [[11.456, 12.096], [8.992, 9.248]],
      chart: [[2, 3.3], [2.1, 4.6]],
      maxError: 2.478e-6,
    },
  },
  65: {
    'single-fresh': {
      gpuSpan: [[14.272, 14.496], [11.936, 12.352]],
      chart: [[2, 3.7], [2, 3]],
      maxError: 3.053e-8,
    },
    'single-grown': {
      gpuSpan: [[14.816, 17.728], [12.096, 15.36]],
      chart: [[2, 4.3], [1.9, 4.2]],
      maxError: 1.243e-6,
    },
    'pair-fresh': {
      gpuSpan: [[14.336, 14.72], [12.096, 12.096]],
      chart: [[2.5, 3.4], [2.4, 3.2]],
      maxError: 4.011e-8,
    },
    'pair-grown': {
      gpuSpan: [[14.208, 14.432], [12.096, 12.192]],
      chart: [[2.2, 3.6], [1.8, 3.3]],
      maxError: 3.373e-6,
    },
  },
  96: {
    'single-fresh': {
      gpuSpan: [[24.928, 32.544], [22.144, 35.36]],
      chart: [[1.9, 3.5], [1.9, 3]],
      maxError: 1.238e-6,
    },
    'single-grown': {
      gpuSpan: [[24.832, 32.96], [21.792, 27.776]],
      chart: [[2.2, 3.1], [2.2, 3.1]],
      maxError: 1.586e-6,
    },
    'pair-fresh': {
      gpuSpan: [[24.736, 25.152], [21.696, 21.76]],
      chart: [[2.5, 2.9], [2.3, 2.5]],
      maxError: 8.685e-7,
    },
    'pair-grown': {
      gpuSpan: [[25.152, 25.248], [21.792, 21.888]],
      chart: [[2, 3.1], [1.8, 3.2]],
      maxError: 2.237e-6,
    },
  },
};
