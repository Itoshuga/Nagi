import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotReminderJob, NagiDatabase } from '../packages/database/src';
import { deliverReminder, startReminderWorker } from '../apps/bot/src/services/reminders';
import type { CommandContext } from '../apps/bot/src/types/command';
type Client = CommandContext['client'];

const job: BotReminderJob = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  token: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  trip: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  guild: '234567890123456789',
  discord: '111111111111111111',
  date: '2028-12-22',
  channel: '555555555555555555',
  configuration_at: '2028-12-21T12:00:00Z',
};
function fixture() {
  const plan = {
    id: job.trip,
    guild_id: job.guild,
    title: 'Tokyo',
    timezone: 'Asia/Tokyo',
    can_manage: true,
    days: [{ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', date: job.date, title: '' }],
    items: [],
  };
  const rpc = vi.fn(
    async (
      name: string,
      _args: Record<string, unknown>,
    ): Promise<{ data: unknown; error: null }> => ({
      data: name === 'bot_command' ? plan : name === 'claim_bot_reminders' ? [job] : null,
      error: null,
    }),
  );
  const send = vi.fn(async (_payload: unknown) => ({ id: '666666666666666666' })),
    has = vi.fn(() => true);
  const channel = { type: 0, guildId: job.guild, permissionsFor: () => ({ has }), send };
  const fetchMember = vi.fn(async () => ({ permissions: { bitfield: 0n } }));
  const guild = { members: { fetch: fetchMember, fetchMe: vi.fn(async () => ({ id: 'bot' })) } };
  const client = {
    isReady: () => true,
    guilds: { fetch: vi.fn(async () => guild) },
    channels: { fetch: vi.fn(async () => channel) },
  };
  const options = {
    client: client as unknown as Client,
    db: { rpc } as unknown as NagiDatabase,
    applicationId: '123456789012345678',
    scope: 'global',
    appUrl: 'https://nagi.test',
    signal: new AbortController().signal,
  };
  return { plan, rpc, send, has, channel, client, fetchMember, options };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe('Daily reminder delivery', () => {
  it('rechecks the creator, organizer rights and destination before a mention-free send', async () => {
    const f = fixture();
    await deliverReminder(job, f.options);
    expect(f.fetchMember).toHaveBeenCalledWith({ user: job.discord, force: true });
    expect(f.rpc.mock.calls[0]).toEqual([
      'bot_command',
      expect.objectContaining({
        p_guild: job.guild,
        p_discord: job.discord,
        p_action: 'reminder_delivery',
        p_data: expect.objectContaining({ configuration_at: job.configuration_at }),
      }),
    ]);
    expect(f.send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        allowedMentions: { parse: [] },
        enforceNonce: true,
        nonce: expect.stringMatching(/^[a-f0-9]{24}$/),
      }),
    );
    expect(f.rpc).toHaveBeenLastCalledWith(
      'finish_bot_reminder',
      expect.objectContaining({
        p_id: job.id,
        p_token: job.token,
        p_status: 'sent',
        p_message: '666666666666666666',
      }),
    );
  });
  it('cancels a reminder disabled or changed since its claim', async () => {
    const f = fixture();
    f.rpc.mockImplementation(async () => ({ data: null, error: null }));
    await deliverReminder(job, f.options);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.rpc).toHaveBeenLastCalledWith(
      'finish_bot_reminder',
      expect.objectContaining({ p_status: 'cancelled' }),
    );
  });
  it('fails closed when the creator left the server', async () => {
    const f = fixture();
    f.fetchMember.mockRejectedValue(new Error('Unknown Member'));
    await deliverReminder(job, f.options);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.rpc).toHaveBeenLastCalledWith(
      'finish_bot_reminder',
      expect.objectContaining({ p_status: 'failed' }),
    );
  });
  it('does not send to another guild or a channel with withdrawn permissions', async () => {
    const f = fixture();
    f.channel.guildId = '345678901234567890';
    await deliverReminder(job, f.options);
    expect(f.send).not.toHaveBeenCalled();
    f.channel.guildId = job.guild;
    f.has.mockReturnValue(false);
    await deliverReminder(job, f.options);
    expect(f.send).not.toHaveBeenCalled();
  });
  it('records ambiguous sends without automatically retrying or duplicating a post', async () => {
    const f = fixture();
    f.send.mockRejectedValue(new Error('Timeout after sending'));
    await deliverReminder(job, f.options);
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.rpc).toHaveBeenLastCalledWith(
      'finish_bot_reminder',
      expect.objectContaining({ p_status: 'unknown', p_error: 'send_unconfirmed' }),
    );
  });
  it('does not publish after shutdown', async () => {
    const f = fixture();
    const controller = new AbortController();
    controller.abort();
    await deliverReminder(job, { ...f.options, signal: controller.signal });
    expect(f.client.guilds.fetch).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
  it('scopes the worker to the configured guild and avoids overlapping ticks', async () => {
    vi.useFakeTimers();
    const f = fixture();
    let resolve: ((value: { data: never[]; error: null }) => void) | undefined;
    f.rpc.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done as never;
        }),
    );
    const worker = startReminderWorker({ ...f.options, scope: `guild:${job.guild}` });
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.rpc).toHaveBeenCalledOnce();
    expect(f.rpc.mock.calls[0]).toEqual([
      'claim_bot_reminders',
      { p_application: f.options.applicationId, p_guild: job.guild },
    ]);
    resolve!({ data: [], error: null });
    await worker.stop();
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.rpc).toHaveBeenCalledOnce();
  });
});
