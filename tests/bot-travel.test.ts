import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BotCommandError,
  type BotTripPlan,
  type BotPlace,
  type NagiDatabase,
} from '../packages/database/src';
import trip from '../apps/bot/src/commands/travel/trip';
import place from '../apps/bot/src/commands/travel/place';
import help from '../apps/bot/src/commands/general/help';
import { handleInteraction } from '../apps/bot/src/handlers/interaction';
import {
  handleAutocomplete,
  handleTravelComponent,
} from '../apps/bot/src/handlers/travel-interactions';
import {
  dayReply,
  itineraryLines,
  itineraryPages,
  placeReply,
} from '../apps/bot/src/embeds/travel';
import {
  dayButtonId,
  interactionRequestId,
  parseDayButton,
  resolveDay,
  tripLocalClock,
} from '../apps/bot/src/services/travel';
import type { CommandContext, NagiCommand } from '../apps/bot/src/types/command';
import { attachPlacePhoto } from '../apps/bot/src/services/place-photo';

const guild = '234567890123456789',
  tripId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  day1 = '11111111-1111-4111-8111-111111111111',
  day2 = '22222222-2222-4222-8222-222222222222';
const entry = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const user = {
  id: '111111111111111111',
  username: 'camille',
  displayAvatarURL: vi.fn(() => 'https://cdn.discordapp.com/embed/avatars/0.png'),
};
const card: BotPlace = {
  id: entry,
  slug: 'senso-ji',
  title: 'Sensō-ji',
  location: 'Asakusa · Tokyo · Japon',
  summary: 'Un temple à découvrir.',
  fields: [],
};
const plan: BotTripPlan = {
  id: tripId,
  guild_id: guild,
  title: 'Tokyo ensemble',
  status: 'planned',
  start_date: '2028-12-22',
  end_date: '2028-12-23',
  timezone: 'Asia/Tokyo',
  version: 3,
  can_edit: true,
  can_manage: true,
  days: [
    { id: day1, date: '2028-12-22', title: 'Asakusa', day_number: 1, sort_order: 0 },
    { id: day2, date: '2028-12-23', title: '', day_number: 2, sort_order: 1 },
  ],
  items: [
    {
      id: 'parent',
      trip_day_id: day1,
      start_time: '09:00',
      end_time: null,
      estimated_duration_minutes: 60,
      notes: 'Rendez-vous à l’entrée',
      sort_order: 1024,
      entry: card,
      stops: [
        {
          id: 'shop',
          entry: { title: 'Boutique', location: '' },
          notes: '',
          duration_minutes: 15,
          sort_order: 1,
        },
        { id: 'unknown', entry: null, notes: '', duration_minutes: null, sort_order: 2 },
        {
          id: 'later',
          entry: { title: 'Café', location: '' },
          notes: '',
          duration_minutes: 10,
          sort_order: 3,
        },
      ],
    },
  ],
};

function fixture(
  command: NagiCommand = trip,
  sub = 'show',
  values: Record<string, string | null> = { voyage: tripId, jour: day1 },
) {
  const rpc = vi.fn((_name: string, args: Record<string, unknown>) => {
    const action = args.p_action;
    const data =
      action === 'trips'
        ? { rows: [{ ...plan, days: 2, steps: 1 }], total: 1 }
        : action === 'plan'
          ? plan
          : action === 'place'
            ? card
            : action === 'places' || action === 'random'
              ? [card]
              : action === 'cities'
                ? [{ id: day1, name: 'Tokyo' }]
                : action === 'categories'
                  ? [{ id: day2, name: 'Tourisme' }]
                  : action === 'reminder'
                    ? {
                        enabled: false,
                        channel: null,
                        time: null,
                        timezone: 'Asia/Tokyo',
                        last: null,
                      }
                    : { id: entry };
    return { data, error: null, abortSignal: vi.fn(async () => ({ data, error: null })) };
  });
  const db = {
    rpc,
    from: vi.fn(() => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { role: 'user' }, error: null }) }),
      }),
    })),
  } as unknown as NagiDatabase;
  const context = {
    db,
    client: { user: { id: '999999999999999999' } } as CommandContext['client'],
    applicationId: '123456789012345678',
    scope: 'global',
    appUrl: 'https://nagi.test',
  };
  const interaction = {
    id: '444444444444444444',
    commandName: command.name,
    guildId: guild,
    user,
    createdAt: new Date('2028-12-22T00:00:00Z'),
    memberPermissions: { bitfield: 0n },
    appPermissions: { has: vi.fn(() => true) },
    options: {
      getSubcommand: () => sub,
      getString: (name: string) => values[name] ?? null,
      getInteger: () => null,
      getBoolean: () => null,
      getChannel: () => null,
      getFocused: () => ({ name: 'voyage', value: 'Tokyo' }),
    },
    deferReply: vi.fn(async () => undefined),
    editReply: vi.fn(async (_payload: unknown) => undefined),
    respond: vi.fn(async () => undefined),
    reply: vi.fn(async () => undefined),
    deferUpdate: vi.fn(async () => undefined),
    followUp: vi.fn(async () => undefined),
    customId: dayButtonId(user.id, tripId, day2, 0),
    message: { author: { id: '999999999999999999' } },
    isStringSelectMenu: () => true,
    values: [entry],
  };
  const registry = new Map([[command.name, command]]);
  const run = () =>
    handleInteraction(
      interaction as unknown as Parameters<typeof handleInteraction>[0],
      registry,
      context,
      [],
    );
  const payload = () =>
    interaction.editReply.mock.calls.at(-1)?.[0] as unknown as {
      embeds: { toJSON(): Record<string, unknown> }[];
      poll?: unknown;
      components?: { toJSON(): Record<string, unknown> }[];
      allowedMentions?: unknown;
    };
  return { interaction, context, rpc, registry, run, payload };
}
afterEach(() => vi.restoreAllMocks());
describe('Travel commands and real Discord definitions', () => {
  it('exposes all eight actions as guild-only definitions and lists them in help', async () => {
    expect(trip.data.toJSON().options?.map((option) => option.name)).toEqual([
      'list',
      'show',
      'today',
      'add',
      'remind',
      'vote',
    ]);
    expect(place.data.toJSON().options?.map((option) => option.name)).toEqual(['search', 'random']);
    expect(trip.data.toJSON().contexts).toEqual([0]);
    const f = fixture(help);
    f.registry.set('trip', trip);
    f.registry.set('place', place);
    await f.run();
    const json = JSON.stringify(f.payload());
    // Builders serialize through .toJSON inside Discord; inspect the fields here.
    const fields = f.payload().embeds[0]!.toJSON().fields;
    expect(JSON.stringify(fields)).toContain('/trip remind');
    expect(JSON.stringify(fields)).toContain('/place random');
    expect(json).not.toContain('SUPABASE');
  });
  it('shows a public itinerary with nested stops, local time and navigation buttons', async () => {
    const f = fixture();
    await f.run();
    expect(f.interaction.deferReply).toHaveBeenCalledWith({});
    const embed = f.payload().embeds[0]!.toJSON();
    expect(embed.description).toContain('09:00');
    expect(embed.description).toContain('≈ 09:15');
    expect(embed.description).toContain('Horaire libre');
    expect(embed.description).toContain('Asia/Tokyo');
    expect(embed.description).toContain('Lieu indisponible');
    expect(JSON.stringify(f.payload().components)).toContain('Jour suivant');
    expect(f.payload().allowedMentions).toEqual({ parse: [] });
    expect(f.rpc.mock.calls[0]![1]).toMatchObject({
      p_application: '123456789012345678',
      p_guild: guild,
      p_discord: user.id,
      p_permissions: '0',
    });
  });
  it('today uses the trip timezone and explains dates outside the trip', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2028-12-21T18:00:00Z'));
    try {
      const f = fixture(trip, 'today', { voyage: tripId });
      await f.run();
      expect(f.payload().embeds[0]!.toJSON().description).toContain('Jour 1');
      vi.setSystemTime(new Date('2029-01-01T00:00:00Z'));
      await f.run();
      expect(f.payload().embeds[0]!.toJSON().description).toContain('Aucune journée');
    } finally {
      vi.useRealTimers();
    }
  });
  it('creates an independent occurrence with a stable request ID, no invented clock and pending by default', async () => {
    const f = fixture(trip, 'add', { voyage: tripId, lieu: entry });
    await f.run();
    const mutation = f.rpc.mock.calls.find((call) => call[1].p_action === 'add')![1];
    expect(mutation.p_data).toEqual({
      trip: tripId,
      entry,
      day: null,
      request: interactionRequestId(f.interaction.id),
    });
    expect(f.payload().embeds[0]!.toJSON().description).toContain('À organiser');
    expect(interactionRequestId(f.interaction.id)).not.toBe(
      interactionRequestId('444444444444444445'),
    );
  });
  it('reports authorization and missing migration errors without leaking database details', async () => {
    const f = fixture();
    f.rpc.mockReturnValue({
      data: null,
      error: { message: 'bot_edit_forbidden' },
      abortSignal: vi.fn(),
    } as never);
    await f.run();
    expect(f.payload().embeds[0]!.toJSON().description).toContain('membres autorisés');
    f.rpc.mockReturnValue({
      data: null,
      error: { message: 'postgresql://secret:password@db', code: 'PGRST202' },
      abortSignal: vi.fn(),
    } as never);
    await f.run();
    expect(f.payload().embeds[0]!.toJSON().description).toContain('mise à jour');
    expect(JSON.stringify(f.payload())).not.toContain('password');
  });
  it('validates reminder time before writing and keeps reminder status available', async () => {
    const f = fixture(trip, 'remind', { voyage: tripId, action: 'on', heure: '25:00' });
    await f.run();
    expect(f.rpc.mock.calls.some((call) => call[1].p_action === 'reminder')).toBe(false);
    expect(f.payload().embeds[0]!.toJSON().description).toContain('HH:MM');
    const status = fixture(trip, 'remind', { voyage: tripId, action: 'status' });
    await status.run();
    expect(status.payload().embeds[0]!.toJSON().description).toContain('désactivés');
  });
  it('creates a public native poll with distinct catalogue choices and checks SendPolls', async () => {
    const f = fixture(trip, 'vote', { voyage: tripId, lieu1: entry, lieu2: day1 });
    await f.run();
    expect(f.interaction.appPermissions.has).toHaveBeenCalledWith(1n << 49n);
    expect(f.payload().poll).toMatchObject({
      duration: 24,
      allowMultiselect: false,
      answers: [{ text: '1. Sensō-ji' }, { text: '2. Sensō-ji' }],
    });
    f.interaction.appPermissions.has.mockReturnValue(false);
    await f.run();
    expect(f.payload().embeds[0]!.toJSON().description).toContain('Créer des sondages');
    const duplicate = fixture(trip, 'vote', { voyage: tripId, lieu1: entry, lieu2: entry });
    await duplicate.run();
    expect(duplicate.payload().poll).toBeUndefined();
  });
  it('searches and randomly suggests published catalogue data without provider requests', async () => {
    const search = fixture(place, 'search', { recherche: entry });
    await search.run();
    expect(search.payload().embeds[0]!.toJSON().title).toBe('Sensō-ji');
    const random = fixture(place, 'random', { ville: day1, categorie: day2 });
    await random.run();
    expect(random.rpc.mock.calls[0]![1]).toMatchObject({
      p_action: 'random',
      p_data: { city: day1, category: day2 },
    });
    expect(random.payload().embeds[0]!.toJSON().description).toContain('Asakusa');
  });
});
describe('Safe autocomplete and persistent message components', () => {
  it('autocompletes current-server trips without deferring a message', async () => {
    const f = fixture();
    await handleAutocomplete(f.interaction as never, f.registry, f.context, []);
    expect(f.interaction.respond).toHaveBeenCalledWith([
      { name: expect.stringContaining('Tokyo ensemble'), value: tripId },
    ]);
    expect(f.interaction.deferReply).not.toHaveBeenCalled();
    f.interaction.options.getFocused = () => ({ name: 'jour', value: '2' });
    await handleAutocomplete(f.interaction as never, f.registry, f.context, []);
    expect(f.interaction.respond).toHaveBeenLastCalledWith([
      { name: 'Jour 2 · 2028-12-23', value: day2 },
    ]);
  });
  it('fails closed when autocomplete is disabled or the provider fails', async () => {
    const f = fixture();
    f.registry.set('trip', { ...trip, isMaintenance: true });
    await handleAutocomplete(f.interaction as never, f.registry, f.context, []);
    expect(f.interaction.respond).toHaveBeenCalledWith([]);
    expect(f.rpc).not.toHaveBeenCalled();
    f.registry.set('trip', trip);
    f.rpc.mockImplementation(() => {
      throw new Error('offline');
    });
    await handleAutocomplete(f.interaction as never, f.registry, f.context, []);
    expect(f.interaction.respond).toHaveBeenLastCalledWith([]);
  });
  it('limits slow autocomplete to a single empty response and aborts its lookup', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      let signal: AbortSignal | undefined;
      f.registry.set('trip', {
        ...trip,
        autocomplete: async (_i, _c, s) => {
          signal = s;
          return new Promise(() => {});
        },
      });
      const pending = handleAutocomplete(f.interaction as never, f.registry, f.context, []);
      await vi.advanceTimersByTimeAsync(1801);
      await pending;
      expect(signal?.aborted).toBe(true);
      expect(f.interaction.respond).toHaveBeenCalledExactlyOnceWith([]);
    } finally {
      vi.useRealTimers();
    }
  });
  it('rechecks authorization and reads fresh data for a navigation click', async () => {
    const f = fixture();
    await handleTravelComponent(f.interaction as never, f.registry, f.context, []);
    expect(f.interaction.deferUpdate).toHaveBeenCalledOnce();
    expect(f.payload().embeds[0]!.toJSON().description).toContain('Jour 2');
    expect(f.rpc.mock.calls[0]![1]).toMatchObject({ p_action: 'plan', p_guild: guild });
    expect(f.interaction.followUp).not.toHaveBeenCalled();
  });
  it('refuses another member’s buttons privately without replacing the original message', async () => {
    const f = fixture();
    f.interaction.customId = dayButtonId('222222222222222222', tripId, day2, 0);
    await handleTravelComponent(f.interaction as never, f.registry, f.context, []);
    expect(f.interaction.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: 64 }));
    expect(f.interaction.deferUpdate).not.toHaveBeenCalled();
    expect(f.interaction.editReply).not.toHaveBeenCalled();
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it('does not update a message when permissions have been withdrawn', async () => {
    const f = fixture();
    f.rpc.mockReturnValue({
      data: null,
      error: { message: 'bot_guild_forbidden' },
      abortSignal: vi.fn(),
    } as never);
    await handleTravelComponent(f.interaction as never, f.registry, f.context, []);
    expect(f.interaction.followUp).toHaveBeenCalledWith(expect.objectContaining({ flags: 64 }));
    expect(f.interaction.editReply).not.toHaveBeenCalled();
  });
});
describe('Presentation bounds and dates', () => {
  it('attaches an uploaded published cover without exposing its private storage path', async () => {
    const version = '99999999-9999-4999-8999-999999999999';
    const photo = { ...card, cover_image_url: `/app/catalog-cover/entries/${entry}/${version}` };
    const download = vi.fn(async () => ({
      data: new Blob(['webp'], { type: 'image/webp' }),
      error: null,
    }));
    const db = { storage: { from: vi.fn(() => ({ download })) } } as unknown as NagiDatabase;
    const payload = await attachPlacePhoto(
      db,
      photo,
      placeReply(photo, guild, 'https://nagi.test', user as never),
    );
    expect(download).toHaveBeenCalledWith(`entries/${entry}/${version}.webp`);
    expect(payload.files).toHaveLength(1);
    expect(JSON.stringify(payload.embeds)).toContain('attachment://nagi-place.webp');
    expect(JSON.stringify(payload.embeds)).not.toContain('/app/catalog-cover');
    download.mockClear();
    await attachPlacePhoto(db, { ...photo, id: day1 }, {});
    expect(download).not.toHaveBeenCalled();
  });
  it('keeps the calendar date in Tokyo, Honolulu and across DST independently of the host', () => {
    const now = new Date('2028-12-21T18:00:00Z');
    expect(tripLocalClock('Asia/Tokyo', now)).toEqual({ date: '2028-12-22', time: '03:00' });
    expect(tripLocalClock('Pacific/Honolulu', now)).toEqual({ date: '2028-12-21', time: '08:00' });
    expect(tripLocalClock('Europe/Paris', new Date('2028-03-26T01:30:00Z')).time).toBe('03:30');
    expect(resolveDay(plan, '2')).toBe(day2);
    expect(resolveDay(plan, '2028-12-22')).toBe(day1);
    expect(() => resolveDay(plan, null, true, now)).not.toThrow();
  });
  it('fits Discord custom IDs even with 20-digit users and supports a fresh process', () => {
    const id = dayButtonId('12345678901234567890', tripId, day1, 9999);
    expect(id.length).toBeLessThanOrEqual(100);
    expect(parseDayButton(id)).toEqual({
      user: '12345678901234567890',
      trip: tripId,
      day: day1,
      page: 9999,
    });
    expect(() => parseDayButton('n:day:malformed')).toThrow(BotCommandError);
  });
  it('paginates long days without losing nested stops or exceeding embed limits', () => {
    const long = {
      ...plan,
      items: Array.from({ length: 50 }, (_, i) => ({
        ...plan.items[0]!,
        id: String(i),
        sort_order: i,
        notes: 'Une note très longue '.repeat(100),
      })),
    };
    const lines = itineraryLines(long.items, 'https://nagi.test', guild),
      pages = itineraryPages(lines);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.join('\n')).toContain('Boutique');
    expect(pages.every((page) => page.length <= 3400)).toBe(true);
    for (let i = 0; i < pages.length; i++) {
      const payload = dayReply(long, day1, i, 'https://nagi.test', user as never);
      const embed = (payload.embeds![0] as { toJSON(): { description: string } }).toJSON();
      expect(embed.description.length).toBeLessThan(4096);
      expect(JSON.stringify(embed).length).toBeLessThan(6000);
    }
  });
  it('keeps practical data before links and never exposes a private or signed image URL', () => {
    const rendered = placeReply(
      {
        ...card,
        cover_image_url: '/app/catalog-cover/private',
        fields: [
          { label: 'Horaires', type: 'text', value: '09:00–17:00' },
          {
            label: 'Sources',
            type: 'buttons',
            value: [{ label: 'Site officiel', url: 'https://example.org/' }],
          },
        ],
      },
      guild,
      'https://nagi.test',
      user as never,
    );
    const embed = (
      rendered.embeds![0] as { toJSON(): { fields: { name: string }[]; thumbnail?: unknown } }
    ).toJSON();
    expect(embed.fields.map((field) => field.name)).toEqual([
      'Informations pratiques',
      'Liens utiles',
    ]);
    expect(embed.thumbnail).toBeUndefined();
  });
});
