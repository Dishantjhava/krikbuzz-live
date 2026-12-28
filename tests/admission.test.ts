import { it, expect, vi } from 'vitest';
import { WorkQueue } from '../server/admission.ts';

it('caps pending work, hands off in order even after rejection and releases capacity', async () => {
  const q = new WorkQueue(1, 2, 1000);
  let reject!: (error: Error) => void;
  const promise = new Promise<number>((_, r) => {
    reject = r;
  });
  const first = q.run(() => promise);
  const order: number[] = [];
  const second = q.run(async () => order.push(2));
  const third = q.run(async () => order.push(3));
  expect(await q.run(async () => order.push(4))).toBeUndefined();
  expect(order).toEqual([]);
  reject(Error('temporary failure'));
  await expect(first).rejects.toThrow('temporary failure');
  await Promise.all([second, third]);
  expect(order).toEqual([2, 3]);
  expect(await q.run(async () => 5)).toBe(5);
});
it('never runs expired work', async () => {
  const q = new WorkQueue(1, 1, 10);
  let finish!: () => void;
  const first = q.run(
    () =>
      new Promise<void>((r) => {
        finish = r;
      }),
  );
  const expired = vi.fn(async () => false);
  expect(await q.run(expired)).toBeUndefined();
  finish();
  await first;
  expect(expired).not.toHaveBeenCalled();
});
