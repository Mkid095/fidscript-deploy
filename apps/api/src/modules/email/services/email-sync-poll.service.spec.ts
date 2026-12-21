import { EmailSyncPollService } from './email-sync-poll.service';

/**
 * The change-set dedupe: this Stalwart build ignores `sinceState`, so
 * `Email/queryChanges` re-reports the whole mailbox on every cycle. The
 * poll service must therefore process only ids new since the previous
 * cycle and no-op when the set is unchanged — otherwise every 8s tick
 * re-fetches, re-upserts and re-broadcasts the entire mailbox.
 */
function makeService(opts: {
  cursorLastState?: string | null;
  added?: string[];
} = {}) {
  let added = [...(opts.added ?? ['a', 'b'])];
  let cursorLastState = opts.cursorLastState === undefined ? 'sbm' : opts.cursorLastState;

  const jmapCalls: Array<{ method: string; args: Record<string, unknown> }> = [];
  const stalwart = {
    jmapCall: jest.fn(async (calls: unknown[]) => {
      const [method, args] = calls[0] as [string, Record<string, unknown>];
      jmapCalls.push({ method, args: args as Record<string, unknown> });
      if (method === 'Email/queryChanges') {
        return { methodResponses: [[method, { newQueryState: 'say', added, removed: [] }, '0']] };
      }
      if (method === 'Email/get') {
        const ids = args.ids as string[];
        return {
          methodResponses: [[method, {
            list: ids.map((id) => ({ id, subject: `s-${id}`, bodyValues: ['bv'], receivedAt: 'now' })),
          }, '1']],
        };
      }
      throw new Error(`unexpected method ${method}`);
    }),
  };
  const state = {
    getCursor: jest.fn(async () => (cursorLastState === null ? null : {
      accountId: 'acc', lastState: cursorLastState, lastPolledAt: new Date(),
    })),
    seedCursor: jest.fn(async () => { cursorLastState = ''; }),
    recordEmptyPoll: jest.fn(async () => undefined),
    commitState: jest.fn(async (_acc: string, s: string) => { cursorLastState = s; }),
    findActiveAccountIds: jest.fn(async () => ['acc']),
  };
  const broadcast = { broadcastReceived: jest.fn(async () => undefined) };
  const mapper = {
    mapEmailRow: jest.fn((row: Record<string, unknown>) => ({
      blobId: `blob-${row.id}`,
      jmapMessageId: String(row.id),
      from: 'from@x', to: 'to@x', subject: String(row.subject ?? ''),
      isRead: false, isStarred: false, isDraft: false, receivedAt: 'now',
    })),
    resolveMailbox: jest.fn(async () => ({ id: 'mb1', projectId: 'p1', localPart: 'info' })),
  };
  const messageStore = { upsertMessage: jest.fn(async () => ({ id: 'msg-1', preview: 'p' })) };

  const service = new EmailSyncPollService(
    stalwart as never, state as never, broadcast as never, mapper as never, messageStore as never,
  );
  return {
    service, state, broadcast, mapper, messageStore, jmapCalls,
    setAdded: (ids: string[]) => { added = ids; },
  };
}

describe('EmailSyncPollService', () => {
  it('first cycle: processes the full reported set', async () => {
    const { service, state, broadcast, messageStore, jmapCalls } = makeService();

    const result = await service.pollAccount('acc');

    expect(result.didWork).toBe(true);
    // queryChanges + one Email/get for the two ids
    expect(jmapCalls.map((c) => c.method)).toEqual(['Email/queryChanges', 'Email/get']);
    expect(jmapCalls[1].args.ids).toEqual(['a', 'b']);
    expect(messageStore.upsertMessage).toHaveBeenCalledTimes(2);
    expect(broadcast.broadcastReceived).toHaveBeenCalledTimes(2);
    expect(state.commitState).toHaveBeenCalledTimes(1);
  });

  it('unchanged set: no-op — no refetch, no upsert, no broadcast, no commit', async () => {
    const { service, state, broadcast, messageStore, jmapCalls } = makeService();
    await service.pollAccount('acc'); // first cycle: full set is processed
    messageStore.upsertMessage.mockClear();
    broadcast.broadcastReceived.mockClear();
    // server re-reports the same two ids (sinceState is ignored)
    const result = await service.pollAccount('acc');

    expect(result.didWork).toBe(false);
    expect(messageStore.upsertMessage).not.toHaveBeenCalled();
    expect(broadcast.broadcastReceived).not.toHaveBeenCalled();
    expect(state.commitState).toHaveBeenCalledTimes(1); // only the first cycle committed
    // second cycle issued only the cheap queryChanges
    expect(jmapCalls.filter((c) => c.method === 'Email/get')).toHaveLength(1);
  });

  it('new mail: processes only the new ids, not the re-reported mailbox', async () => {
    const { service, messageStore, jmapCalls, setAdded } = makeService({ added: ['a', 'b'] });
    await service.pollAccount('acc');
    messageStore.upsertMessage.mockClear();
    setAdded(['a', 'b', 'c']); // one arrival: the re-reported set gains 'c'
    const result = await service.pollAccount('acc');

    expect(result.didWork).toBe(true);
    const gets = jmapCalls.filter((c) => c.method === 'Email/get');
    expect(gets[1].args.ids).toEqual(['c']); // second fetch carries only the new id
    expect(messageStore.upsertMessage).toHaveBeenCalledTimes(1);
  });

  it('empty mailbox: records an empty poll and does no work', async () => {
    const { service, state, messageStore } = makeService({ added: [] });

    const result = await service.pollAccount('acc');

    expect(result.didWork).toBe(false);
    expect(state.recordEmptyPoll).toHaveBeenCalledTimes(1);
    expect(messageStore.upsertMessage).not.toHaveBeenCalled();
  });

  it('unseeded account: seeds the cursor and skips JMAP entirely', async () => {
    const { service, state, jmapCalls } = makeService({ cursorLastState: null });

    const result = await service.pollAccount('acc');

    expect(result.didWork).toBe(false);
    expect(state.seedCursor).toHaveBeenCalledTimes(1);
    expect(jmapCalls.length).toBe(0);
  });
});
