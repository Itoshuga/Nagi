import { createHash } from 'node:crypto';
import { BotCommandError, BotTravelService, type BotTripPlan } from '@nagi/database';
import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  MessageComponentInteraction,
} from 'discord.js';
import type { CommandContext } from '../types/command';

export type TravelInteraction =
  AutocompleteInteraction | ChatInputCommandInteraction | MessageComponentInteraction;
export const isUuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
export function travelService(interaction: TravelInteraction, context: CommandContext) {
  if (!interaction.guildId || !interaction.memberPermissions)
    throw new BotCommandError('bot_guild_required');
  return new BotTravelService(context.db, {
    application: context.applicationId,
    guild: interaction.guildId,
    discord: interaction.user.id,
    permissions: interaction.memberPermissions.bitfield.toString(),
  });
}
/** Stable across retries of the same interaction; two deliberate uses remain distinct. */
export function interactionRequestId(id: string) {
  const hex = createHash('sha256')
    .update('nagi:discord:' + id)
    .digest('hex')
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}
export function tripLocalClock(timezone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const value = (key: string) => parts.find((p) => p.type === key)!.value;
  return {
    date: `${value('year')}-${value('month')}-${value('day')}`,
    time: `${value('hour')}:${value('minute')}`,
  };
}
export async function resolveTrip(service: BotTravelService, input: string, signal?: AbortSignal) {
  if (isUuid(input)) return service.plan(input, signal);
  const found = await service.trips(input, 0, 25, signal);
  const exact = found.rows.filter(
    (trip) => trip.title.toLocaleLowerCase('fr') === input.trim().toLocaleLowerCase('fr'),
  );
  const chosen = exact.length === 1 ? exact[0] : found.total === 1 ? found.rows[0] : undefined;
  if (!chosen)
    throw new BotCommandError(found.total ? 'bot_trip_ambiguous' : 'bot_trip_unavailable');
  return service.plan(chosen.id, signal);
}
export function resolveDay(
  plan: BotTripPlan,
  input: string | null,
  todayOnly = false,
  now = new Date(),
) {
  if (input === 'pending') return 'pending';
  const today = tripLocalClock(plan.timezone, now).date;
  const selected = input
    ? plan.days.find(
        (day, index) => day.id === input || String(index + 1) === input || day.date === input,
      )
    : (plan.days.find((day) => day.date === today) ?? (todayOnly ? undefined : plan.days[0]));
  if (selected) return selected.id;
  if (todayOnly) throw new BotCommandError('bot_no_today');
  if (!input && !plan.days.length) return 'pending';
  throw new BotCommandError('bot_day_unavailable');
}
const pack = (id: string) => id.replaceAll('-', '');
const unpack = (id: string) =>
  `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
export const dayButtonId = (user: string, trip: string, day: string, page: number) =>
  `n:day:${user}:${pack(trip)}:${day === 'pending' ? 'p' : pack(day)}:${page}`;
export function parseDayButton(id: string) {
  const match = /^n:day:(\d{17,20}):([a-f0-9]{32}):(p|[a-f0-9]{32}):(\d{1,4})$/.exec(id);
  if (!match) throw new BotCommandError('bot_button_expired');
  return {
    user: match[1]!,
    trip: unpack(match[2]!),
    day: match[3] === 'p' ? 'pending' : unpack(match[3]!),
    page: Number(match[4]),
  };
}
export const botErrors: Record<string, string> = {
  bot_guild_required:
    'Retrouve-moi dans un salon de ton serveur Discord pour utiliser cette commande.',
  bot_profile_required:
    'Connecte-toi une première fois au site Nagi avec ton compte Discord, puis réessaie. Aye Sir !',
  bot_guild_forbidden:
    'Ce serveur n’est plus accessible à Nagi. Vérifie que le bot y est bien installé.',
  bot_trip_unavailable:
    'Je ne retrouve pas ce voyage dans ce serveur. Sélectionne-le dans les suggestions.',
  bot_trip_ambiguous:
    'Plusieurs voyages correspondent. Choisis le bon dans les suggestions pour éviter de nous tromper !',
  bot_day_unavailable: 'Cette journée n’existe plus dans ce voyage. Choisis une autre journée.',
  bot_edit_forbidden: 'Seuls les membres autorisés à modifier ce voyage peuvent y ajouter un lieu.',
  bot_manage_forbidden: 'Seuls les organisateurs de ce voyage peuvent configurer ses rappels.',
  bot_place_unavailable: 'Cette fiche n’est plus disponible dans le catalogue publié.',
  bot_no_today:
    'Aucune journée du voyage ne correspond à aujourd’hui dans son fuseau horaire. Utilise /trip show pour choisir une journée.',
  bot_no_places:
    'Aucun lieu publié ne correspond à ces critères. Essaie une autre ville ou catégorie.',
  bot_filter_invalid: 'Choisis une ville ou une catégorie dans les suggestions du catalogue.',
  bot_time_invalid:
    'Indique une heure au format HH:MM, par exemple 09:00. Elle sera interprétée dans le fuseau du voyage.',
  bot_button_expired:
    'Cette navigation n’est plus disponible. Relance la commande pour repartir du bon pied.',
  bot_button_owner:
    'Ces boutons accompagnent la demande d’un autre membre. Lance ta propre commande pour parcourir le voyage.',
  bot_poll_choices: 'Choisis au moins deux lieux différents dans les suggestions du catalogue.',
  bot_channel_forbidden:
    'Le salon doit être visible et accessible en écriture pour toi et pour Nagi.',
  bot_poll_forbidden: 'Nagi a besoin de la permission « Créer des sondages » dans ce salon.',
  bot_migration_required: 'Les nouvelles commandes attendent la mise à jour de la base Nagi.',
};
