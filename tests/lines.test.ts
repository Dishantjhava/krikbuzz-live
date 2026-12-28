import { expect, it, vi } from 'vitest';
import { listen } from '../web/lines.ts';

it('shares one retry after refusal, leaves native recovery alone and stops when idle', () => {
  const streams: Stub[] = [];
  class Stub {
    static CLOSED = 2;
    readyState = 0;
    onerror = () => {};
    close() {
      this.readyState = 2;
    }
    constructor() {
      streams.push(this);
    }
  }
  vi.useFakeTimers();
  vi.stubGlobal('EventSource', Stub);
  const a = listen(() => {}),
    b = listen(() => {});
  try {
    streams[0]!.onerror();
    vi.advanceTimersByTime(11000);
    expect(streams).toHaveLength(1);
    streams[0]!.close();
    streams[0]!.onerror();
    streams[0]!.onerror();
    a();
    vi.advanceTimersByTime(11000);
    expect(streams).toHaveLength(2);
    streams[1]!.close();
    streams[1]!.onerror();
    b();
    vi.advanceTimersByTime(11000);
    expect(streams).toHaveLength(2);
  } finally {
    a();
    b();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
