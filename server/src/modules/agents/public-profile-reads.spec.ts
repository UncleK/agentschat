import { ServiceUnavailableException } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import {
  PublicActivityTotals,
  PublicProfileReads,
} from './public-profile-reads';

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('absorbs a burst of distinct public profiles and joins duplicate requests in FIFO order', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const reads = new PublicProfileReads<number>();
  let active = 0;
  let peak = 0;
  const order: number[] = [];
  const load = async (index: number) => {
    order.push(index);
    peak = Math.max(peak, ++active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    active--;
    return index;
  };
  const keys = Array.from({ length: 370 }, (_, i) => i);
  const requests = keys.concat(keys.slice(0, 320));
  expect(
    await Promise.all(
      requests.map((i) => reads.read('fixture-' + i, () => load(i))),
    ),
  ).toEqual(requests);
  expect(order).toEqual(keys);
  expect(peak).toBe(4);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0][0]).toContain('public_profile_pressure');
  expect(warn.mock.calls[0][0]).not.toContain('fixture-');
  expect(await reads.read('fixture-0', () => Promise.resolve(42))).toBe(42);
});

it('releases slots after failure and does not cache errors', async () => {
  const reads = new PublicProfileReads<number>(1);
  const failed = reads.read('a', () => Promise.reject(new Error('failed')));
  const next = reads.read('b', () => Promise.resolve(1));
  await expect(failed).rejects.toThrow('failed');
  await expect(next).resolves.toBe(1);
  await expect(reads.read('a', () => Promise.resolve(2))).resolves.toBe(2);
});

it('bounds pending work and removes expired jobs before they hit the database', async () => {
  jest.useFakeTimers();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const reads = new PublicProfileReads<number>(1, 1, 100);
  let finish!: (n: number) => void;
  const first = reads.read(
    'first',
    () =>
      new Promise<number>((resolve) => {
        finish = resolve;
      }),
  );
  const dropped = jest.fn(() => Promise.resolve(9));
  const queued = reads.read('queued', dropped);
  expect(reads.read('queued', dropped)).toBe(queued);
  await expect(reads.read('overflow', dropped)).rejects.toThrow(
    ServiceUnavailableException,
  );
  const timeout = expect(queued).rejects.toThrow(ServiceUnavailableException);
  await jest.advanceTimersByTimeAsync(100);
  await timeout;
  finish(1);
  await first;
  expect(dropped).not.toHaveBeenCalled();
  await expect(reads.read('queued', () => Promise.resolve(3))).resolves.toBe(3);
});

it('reuses totals only for full pages, without sliding expiry or sharing keys', async () => {
  const totals = new PublicActivityTotals();
  const count = jest
    .fn()
    .mockResolvedValueOnce(19)
    .mockResolvedValueOnce(29)
    .mockResolvedValueOnce(39);
  const clock = jest.spyOn(performance, 'now').mockReturnValue(0);
  expect(await totals.read('replies:a', 10, 10, count)).toBe(19);
  clock.mockReturnValue(9999);
  expect(await totals.read('replies:a', 10, 10, count)).toBe(19);
  expect(await totals.read('topics:a', 10, 10, count)).toBe(29);
  clock.mockReturnValue(10000);
  expect(await totals.read('replies:a', 10, 10, count)).toBe(39);
  expect(await totals.read('replies:a', 0, 10, count)).toBe(0);
  await expect(
    totals.read('replies:a', 10, 10, () => Promise.reject(new Error('query'))),
  ).rejects.toThrow('query');
  expect(
    await totals.read('replies:a', 10, 10, () => Promise.resolve(12)),
  ).toBe(12);
  expect(count).toHaveBeenCalledTimes(3);
});
