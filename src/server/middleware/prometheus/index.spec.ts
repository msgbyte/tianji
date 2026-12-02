import { beforeEach, describe, expect, test, vi } from 'vitest';
import Prometheus from 'prom-client';
import { prometheusApiVersion } from './index.js';

describe('prometheusApiVersion', () => {
  beforeEach(() => {
    Prometheus.register.clear();
    vi.restoreAllMocks();
  });

  test('uses 20ms default eventLoopMonitoringPrecision instead of defaultMetricsInterval', () => {
    const collectSpy = vi
      .spyOn(Prometheus, 'collectDefaultMetrics')
      .mockImplementation(() => {});

    prometheusApiVersion({ defaultMetricsInterval: 10000 });

    expect(collectSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        eventLoopMonitoringPrecision: 20,
      })
    );
  });

  test('respects custom eventLoopMonitoringPrecision option', () => {
    const collectSpy = vi
      .spyOn(Prometheus, 'collectDefaultMetrics')
      .mockImplementation(() => {});

    prometheusApiVersion({
      defaultMetricsInterval: 10000,
      eventLoopMonitoringPrecision: 50,
    });

    expect(collectSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        eventLoopMonitoringPrecision: 50,
      })
    );
  });
});
