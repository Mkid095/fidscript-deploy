import { BuildConcurrencyService } from './build-concurrency.service';

/**
 * The global build cap, as the queue leans on it: one (or two) builds at a
 * time, the rest WAIT in order. The cap is what keeps a small box out of
 * swap; FIFO is what keeps the wait fair and its order knowable — the
 * dashboard's "queue position" is only true if the slots hand out in the
 * order the asks came in.
 */
describe('the global build concurrency cap', () => {
  function makeService(cap: string, slotHoldMs?: string) {
    const service = new BuildConcurrencyService({
      get: jest.fn((key: string) =>
        key === 'MAX_CONCURRENT_BUILDS'
          ? cap
          : key === 'MAX_SLOT_HOLD_MS'
            ? slotHoldMs
            : undefined,
      ),
    } as never);
    return service;
  }

  it('lets the cap run at once, then the next in line takes the first freed slot', async () => {
    const service = makeService('1');
    const first = await service.acquire();
    const secondP = service.acquire(); // holds the only extra ask

    // With one slot the second ask cannot run while the first holds it.
    await new Promise((r) => setTimeout(r, 10));
    expect(service.activeCount).toBe(1);
    expect(service.waitingCount).toBe(1);

    // Freeing the first hands the slot to the WAITER, not to nothing.
    first();
    await secondP;
    expect(service.activeCount).toBe(1);
    expect(service.waitingCount).toBe(0);
  });

  it('hands slots out in the order the asks came in (FIFO)', async () => {
    const service = makeService('1');
    const first = await service.acquire();
    const asks: string[] = [];
    const second = service.acquire().then((release) => {
      asks.push('second');
      return release;
    });
    const third = service.acquire().then((release) => {
      asks.push('third');
      return release;
    });

    // Freeing the first hands the slot to the HEAD of the line — the
    // second ask — and only to it.
    first();
    const secondRelease = await second;
    expect(asks).toEqual(['second']);

    // And so the next free goes to the third: the wait is a line, not a
    // draw.
    secondRelease();
    const thirdRelease = await third;
    thirdRelease();
    expect(asks).toEqual(['second', 'third']);
    expect(service.waitingCount).toBe(0);
  });

  it('gives a slot back only once even when the holder is called twice', async () => {
    const service = makeService('1');
    const first = await service.acquire();
    const next = service.acquire();

    first();
    first(); // idempotent: the slot was already back

    await next;
    expect(service.activeCount).toBe(1);
  });

  it('falls back to two builds when the cap is absent or nonsense', async () => {
    for (const cap of ['not-a-number', '0', '']) {
      const service = makeService(cap);
      const a = await service.acquire();
      const b = await service.acquire();
      // Both run: the default is two, and a broken value must not read
      // as "nothing may build".
      expect(service.activeCount).toBe(2);
      a();
      b();
    }
  });

  it('force-releases a slot held past the bound, so the line never stops moving', async () => {
    // The wedge this class of fix exists for: a build that grabs a slot and
    // never gives it back (a hang). Left alone, that parks every later
    // build for the life of the process. The watchdog bounds it.
    jest.useFakeTimers();
    const service = makeService('1', '1000'); // cap one, hold bound one second
    service.onModuleInit();
    try {
      const held = await service.acquire();
      expect(service.activeCount).toBe(1);

      // A second ask waits behind the slot the first one is (improperly)
      // still holding.
      const nextP = service.acquire();
      await Promise.resolve();
      expect(service.waitingCount).toBe(1);

      // Let the first sweep run, past the hold bound: the hung slot is
      // taken back and handed to the waiter.
      await jest.advanceTimersByTimeAsync(30_000);
      expect(service.forcedReleases).toBe(1);
      const nextRelease = await nextP;
      expect(service.activeCount).toBe(1);
      expect(service.waitingCount).toBe(0);
      void held; // the original release is a no-op now: its slot was taken

      // A normal release from the NEW holder does not trip the backstop
      // a second time.
      nextRelease();
      expect(service.activeCount).toBe(0);
      expect(service.forcedReleases).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
