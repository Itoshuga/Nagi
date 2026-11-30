import type { NagiDatabase } from './client';
import type { Json } from './database.types';

export type BotPlace = {
  id?: string;
  slug?: string;
  title: string;
  summary?: string;
  description?: string;
  location: string;
  category?: string;
  cover_image_url?: string | null;
  photo?: {
    imageUrl?: string;
    thumbnailUrl?: string;
    sourceUrl?: string;
    link?: string;
    creator?: string;
    license?: string;
  } | null;
  fields?: { label: string; type: string; value: Json }[];
};
export type BotDay = {
  id: string;
  date: string | null;
  title: string;
  day_number: number;
  sort_order: number;
};
export type BotStop = {
  id: string;
  duration_minutes: number | null;
  notes: string;
  sort_order: number;
  entry: BotPlace | null;
};
export type BotItem = {
  id: string;
  trip_day_id: string | null;
  start_time: string | null;
  end_time: string | null;
  estimated_duration_minutes: number | null;
  notes: string;
  sort_order: number;
  entry: BotPlace | null;
  stops: BotStop[];
};
export type BotTripCard = {
  id: string;
  title: string;
  status: string;
  start_date: string | null;
  end_date: string | null;
  timezone: string;
  steps: number;
  days: number;
};
export type BotTripPlan = Omit<BotTripCard, 'steps' | 'days'> & {
  guild_id: string;
  version: number;
  can_edit: boolean;
  can_manage: boolean;
  days: BotDay[];
  items: BotItem[];
};
export type BotReminder = {
  enabled: boolean;
  channel: string | null;
  time: string | null;
  timezone: string;
  last: { date: string; status: string; error: string | null } | null;
};
export type BotReminderJob = {
  id: string;
  token: string;
  trip: string;
  date: string;
  channel: string;
  configuration_at: string;
  guild: string;
  discord: string;
};
export type BotIdentity = {
  application: string;
  guild: string;
  discord: string;
  permissions: string;
};
export class BotCommandError extends Error {
  constructor(public readonly kind: string) {
    super(kind);
    this.name = 'BotCommandError';
  }
}

/** Only the trusted bot may supply an identity verified by a Discord interaction. */
export class BotTravelService {
  constructor(
    private readonly db: NagiDatabase,
    private readonly identity: BotIdentity,
  ) {}
  private async request<T>(action: string, data: Json = {}, signal?: AbortSignal): Promise<T> {
    const query = this.db.rpc('bot_command', {
      p_application: this.identity.application,
      p_guild: this.identity.guild,
      p_discord: this.identity.discord,
      p_permissions: this.identity.permissions,
      p_action: action,
      p_data: data,
    });
    const result = await (signal ? query.abortSignal(signal) : query);
    if (result.error) {
      const kind = /^bot_[a-z_]+$/.test(result.error.message)
        ? result.error.message
        : result.error.message === 'trip_forbidden'
          ? 'bot_edit_forbidden'
          : result.error.code === 'PGRST202'
            ? 'bot_migration_required'
            : 'bot_unavailable';
      throw new BotCommandError(kind);
    }
    return result.data as unknown as T;
  }
  trips(query = '', offset = 0, limit = 10, signal?: AbortSignal) {
    return this.request<{ rows: BotTripCard[]; total: number }>(
      'trips',
      { query, offset, limit },
      signal,
    );
  }
  plan(trip: string, signal?: AbortSignal) {
    return this.request<BotTripPlan>('plan', { trip }, signal);
  }
  places(
    query: string,
    filters: { city?: string; category?: string; limit?: number } = {},
    signal?: AbortSignal,
  ) {
    return this.request<BotPlace[]>(
      'places',
      { query: query.normalize('NFD').replace(/\p{M}/gu, ''), ...filters },
      signal,
    );
  }
  place(id: string, signal?: AbortSignal) {
    return this.request<BotPlace>('place', { id }, signal);
  }
  random(filters: { city?: string; category?: string }) {
    return this.request<BotPlace[]>('random', filters);
  }
  options(kind: 'cities' | 'categories', query: string, signal?: AbortSignal) {
    return this.request<{ id: string; name: string }[]>(kind, { query }, signal);
  }
  add(trip: string, entry: string, day: string | null, request: string) {
    return this.request<{ id: string }>('add', { trip, entry, day, request });
  }
  reminder(
    trip: string,
    action: 'on' | 'off' | 'status',
    options: { channel?: string; time?: string } = {},
  ) {
    return this.request<BotReminder>('reminder', { trip, action, ...options });
  }
  reminderPlan(job: BotReminderJob) {
    return this.request<BotTripPlan | null>('reminder_delivery', {
      trip: job.trip,
      channel: job.channel,
      configuration_at: job.configuration_at,
    });
  }
}

export async function claimBotReminders(db: NagiDatabase, application: string, guild?: string) {
  const result = await db.rpc('claim_bot_reminders', {
    p_application: application,
    ...(guild ? { p_guild: guild } : {}),
  });
  if (result.error)
    throw new BotCommandError(
      result.error.code === 'PGRST202' ? 'bot_migration_required' : 'bot_unavailable',
    );
  return result.data as unknown as BotReminderJob[];
}
export async function finishBotReminder(
  db: NagiDatabase,
  job: BotReminderJob,
  status: 'sent' | 'failed' | 'cancelled' | 'unknown',
  message?: string,
  error?: string,
) {
  const result = await db.rpc('finish_bot_reminder', {
    p_id: job.id,
    p_token: job.token,
    p_status: status,
    p_message: message ?? null,
    p_error: error ?? null,
  });
  if (result.error) throw new BotCommandError('bot_unavailable');
}
