interface Counter {
  inc(): void;
  value(): number;
}

interface Histogram {
  observe(value: number): void;
  getStats(): { count: number; sum: number; avg: number; p50: number; p95: number; p99: number };
}

function counter(): Counter {
  let total = 0;
  return {
    inc() {
      total += 1;
    },
    value() {
      return total;
    },
  };
}

function histogram(): Histogram {
  let count = 0;
  let sum = 0;
  const values: number[] = [];

  return {
    observe(value: number) {
      count += 1;
      sum += value;
      values.push(value);
    },
    getStats() {
      if (count === 0) {
        return { count: 0, sum: 0, avg: 0, p50: 0, p95: 0, p99: 0 };
      }

      const sorted = [...values].sort((a, b) => a - b);

      function percentile(p: number): number {
        const index = Math.ceil((p / 100) * sorted.length) - 1;
        return sorted[Math.max(0, index)];
      }

      return {
        count,
        sum,
        avg: sum / count,
        p50: percentile(50),
        p95: percentile(95),
        p99: percentile(99),
      };
    },
  };
}

export const metrics = {
  cache_hit_total: counter(),
  cache_miss_total: counter(),
  checkout_failures_total: counter(),
  erp_integration_duration_seconds: histogram(),
};
