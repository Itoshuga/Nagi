import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  escapeMarkdown,
  type InteractionEditReplyOptions,
  type User,
} from 'discord.js';
import {
  chronologicalTripItems,
  formatTripDuration,
  tripDateLabel,
  catalogButtonsValue,
  externalHttpUrl,
} from '@nagi/shared';
import type { BotItem, BotPlace, BotTripCard, BotTripPlan } from '@nagi/database';
import { dayButtonId, tripLocalClock } from '../services/travel';

export const clip = (text: string, max: number) =>
  text.length > max ? text.slice(0, max - 1) + '…' : text;
export const text = (value: string, max = 160) =>
  escapeMarkdown(clip(value.replace(/[\r\n]+/g, ' ').replaceAll('@', '＠'), max));
function boundedLines(lines: string[], max: number) {
  const kept: string[] = [];
  let length = 0;
  for (const line of lines)
    if (length + line.length + 1 <= max) {
      kept.push(line);
      length += line.length + 1;
    }
  return kept.join('\n');
}
const clock = (value: string | null) => value?.slice(0, 5) ?? 'Libre';
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const fromMinutes = (value: number) =>
  `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
export function appLink(base: string, path: string) {
  return new URL(path, base).href;
}
export const tripLink = (base: string, guild: string, trip: string, day?: string) =>
  appLink(base, `/app/${guild}/trips/${trip}${day ? `?day=${encodeURIComponent(day)}` : ''}`);
const placeLink = (base: string, guild: string, place: BotPlace) =>
  place.id && place.slug
    ? appLink(base, `/app/${guild}/fiches/${place.id}/${encodeURIComponent(place.slug)}`)
    : undefined;
const namedPlace = (place: BotPlace | null, base: string, guild: string) => {
  const label = text(place?.title ?? 'Lieu indisponible', 90),
    href = place && placeLink(base, guild, place);
  return href ? `[${label}](${href})` : label;
};
export function travelEmbed(
  title: string,
  user?: Pick<User, 'username' | 'displayAvatarURL'>,
  timezone = 'Europe/Paris',
  now = new Date(),
) {
  const embed = new EmbedBuilder().setColor(0x73a6df).setTitle(clip(title, 256));
  if (user)
    embed.setFooter({
      text: clip(
        `Demandé par @${user.username} • ${new Intl.DateTimeFormat('fr-FR', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' }).format(now)}`,
        512,
      ),
      iconURL: user.displayAvatarURL({ extension: 'png', size: 64 }),
    });
  return embed;
}
const openButton = (url: string, label = 'Ouvrir dans Nagi') =>
  new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url);
const statusLabels: Record<string, string> = {
  draft: 'Brouillon',
  planned: 'Planifié',
  ongoing: 'En cours',
  completed: 'Terminé',
  cancelled: 'Annulé',
};

export function tripListReply(
  rows: BotTripCard[],
  total: number,
  offset: number,
  guild: string,
  base: string,
  user: User,
): InteractionEditReplyOptions {
  const embed = travelEmbed('Aye Sir ! Nos prochaines aventures.', user).setDescription(
    rows.length
      ? rows
          .map(
            (trip) =>
              `**[${text(trip.title, 80)}](${tripLink(base, guild, trip.id)})**\n${[
                statusLabels[trip.status] ?? trip.status,
                trip.start_date
                  ? tripDateLabel(trip.start_date, {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                    })
                  : 'Dates à définir',
                `${trip.days} jour${trip.days > 1 ? 's' : ''}`,
                `${trip.steps} étape${trip.steps > 1 ? 's' : ''}`,
              ].join(' · ')}`,
          )
          .join('\n\n')
      : 'Pas encore de voyage dans ce serveur. Notre prochaine aventure reste à imaginer !',
  );
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (offset > 0)
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`n:list:${user.id}:${Math.max(0, offset - 10)}`)
        .setLabel('Précédents')
        .setStyle(ButtonStyle.Secondary),
    );
  if (offset + rows.length < total)
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`n:list:${user.id}:${offset + 10}`)
        .setLabel('Suivants')
        .setStyle(ButtonStyle.Secondary),
    );
  row.addComponents(openButton(appLink(base, `/app/${guild}/trips`), 'Voir les voyages'));
  if (total > 10)
    embed.addFields({
      name: 'Voyages',
      value: `${offset + 1}–${offset + rows.length} sur ${total}`,
    });
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

/** Split whole lines rather than cutting an activity or losing a nested stop. */
export function itineraryPages(lines: string[], max = 3400) {
  const pages: string[] = [];
  let page = '';
  for (const line of lines) {
    if (page && page.length + line.length + 1 > max) {
      pages.push(page);
      page = '';
    }
    page += (page ? '\n' : '') + line;
  }
  if (page) pages.push(page);
  return pages.length ? pages : ['Aucune étape pour cette journée. Place à l’improvisation !'];
}
export function itineraryLines(items: BotItem[], base: string, guild: string) {
  return chronologicalTripItems(items).flatMap((item, index) => {
    const duration =
      item.start_time && item.end_time
        ? minutes(item.end_time) - minutes(item.start_time)
        : item.estimated_duration_minutes;
    const timing = clock(item.start_time) + (item.end_time ? `–${clock(item.end_time)}` : '');
    const lines = [
      `\n**${index + 1}. ${timing}** · ${namedPlace(item.entry, base, guild)}${duration != null ? ` · ${formatTripDuration(duration)}` : ''}`,
    ];
    if (item.entry?.location) lines.push(`> ${text(item.entry.location, 150)}`);
    if (item.notes) lines.push(`> ${text(item.notes, 150)}`);
    let elapsed: number | null = 0;
    for (const stop of item.stops) {
      const start = item.start_time && elapsed !== null ? minutes(item.start_time) + elapsed : null;
      const label = start !== null && start < 1440 ? `≈ ${fromMinutes(start)}` : 'Horaire libre';
      lines.push(
        `↳ ${label} · ${namedPlace(stop.entry, base, guild)}${stop.duration_minutes != null ? ` · ${formatTripDuration(stop.duration_minutes)}` : ''}`,
      );
      if (stop.notes) lines.push(`> ${text(stop.notes, 120)}`);
      elapsed =
        elapsed === null || stop.duration_minutes === null ? null : elapsed + stop.duration_minutes;
    }
    return lines;
  });
}
export function dayReply(
  plan: BotTripPlan,
  dayId: string,
  requestedPage: number,
  base: string,
  user?: User,
  now = new Date(),
): InteractionEditReplyOptions {
  const index = plan.days.findIndex((day) => day.id === dayId),
    day = plan.days[index];
  const pending = dayId === 'pending';
  const items = plan.items.filter((item) => item.trip_day_id === (pending ? null : dayId));
  const pages = itineraryPages(itineraryLines(items, base, plan.guild_id));
  const page = Math.max(0, Math.min(pages.length - 1, requestedPage));
  const local = tripLocalClock(plan.timezone, now);
  const next =
    day?.date === local.date
      ? chronologicalTripItems(items).find(
          (item) => item.start_time && item.start_time.slice(0, 5) >= local.time,
        )
      : undefined;
  const label = pending
    ? 'À organiser'
    : `Jour ${index + 1}${day?.date ? ' · ' + tripDateLabel(day.date, { weekday: 'long', day: 'numeric', month: 'long' }) : ''}`;
  const embed = travelEmbed(`Aye Sir ! ${plan.title}`, user, plan.timezone, now).setDescription(
    [
      `**${text(label, 180)}**${day?.title ? `\n${text(day.title)}` : ''}`,
      page === 0
        ? pending
          ? 'Nos idées à garder sous la patte.'
          : 'Voilà notre programme. Prêts pour l’aventure ?'
        : null,
      pages[page],
      `\n${items.length} étape${items.length > 1 ? 's' : ''} · ${items.reduce((sum, item) => sum + item.stops.length, 0)} arrêt(s) · Horaires locaux : ${text(plan.timezone, 80)}${pages.length > 1 ? ` · Page ${page + 1}/${pages.length}` : ''}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  );
  if (next && page === 0)
    embed.addFields({
      name: 'Prochaine étape',
      value: `${clock(next.start_time)} · ${text(next.entry?.title ?? 'Lieu indisponible', 100)}`,
    });
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (user && !pending && index > 0)
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(dayButtonId(user.id, plan.id, plan.days[index - 1]!.id, 0))
        .setLabel('Jour précédent')
        .setStyle(ButtonStyle.Secondary),
    );
  if (user && !pending && index < plan.days.length - 1)
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(dayButtonId(user.id, plan.id, plan.days[index + 1]!.id, 0))
        .setLabel('Jour suivant')
        .setStyle(ButtonStyle.Secondary),
    );
  row.addComponents(openButton(tripLink(base, plan.guild_id, plan.id, dayId)));
  const components = [row];
  if (user && pages.length > 1) {
    const pager = new ActionRowBuilder<ButtonBuilder>();
    if (page > 0)
      pager.addComponents(
        new ButtonBuilder()
          .setCustomId(dayButtonId(user.id, plan.id, dayId, page - 1))
          .setLabel('Page précédente')
          .setStyle(ButtonStyle.Secondary),
      );
    if (page < pages.length - 1)
      pager.addComponents(
        new ButtonBuilder()
          .setCustomId(dayButtonId(user.id, plan.id, dayId, page + 1))
          .setLabel('Page suivante')
          .setStyle(ButtonStyle.Secondary),
      );
    if (pager.components.length) components.push(pager);
  }
  return { embeds: [embed], components, allowedMentions: { parse: [] } };
}

export function placeReply(
  place: BotPlace,
  guild: string,
  base: string,
  user: User,
): InteractionEditReplyOptions {
  const embed = travelEmbed(place.title, user).setDescription(
    clip(
      [
        place.category ? `**${text(place.category)}**` : null,
        place.location ? text(place.location) : null,
        place.summary
          ? text(place.summary, 1000)
          : place.description
            ? text(place.description.replace(/<[^>]*>/g, ''), 1000)
            : 'Une découverte à explorer ensemble !',
      ]
        .filter(Boolean)
        .join('\n\n'),
      2400,
    ),
  );
  const practical: string[] = [],
    links: { label: string; url: string }[] = [];
  for (const field of place.fields ?? []) {
    if (field.type === 'buttons') {
      const parsed = catalogButtonsValue.safeParse(field.value);
      if (parsed.success)
        links.push(...parsed.data.map((button) => ({ label: button.label, url: button.url })));
    } else if (field.value !== null && field.value !== '' && typeof field.value !== 'object') {
      const value =
        typeof field.value === 'boolean' ? (field.value ? 'Oui' : 'Non') : String(field.value);
      if (field.type === 'url' && externalHttpUrl(value))
        links.push({ label: field.label, url: externalHttpUrl(value)! });
      else practical.push(`**${text(field.label, 60)}** · ${text(value, 120)}`);
    }
  }
  if (practical.length)
    embed.addFields({ name: 'Informations pratiques', value: boundedLines(practical, 1000) });
  const useful = boundedLines(
    links.slice(0, 5).map((link) => `[${text(link.label, 70)}](${link.url})`),
    1000,
  );
  if (useful) embed.addFields({ name: 'Liens utiles', value: useful });
  const image = place.cover_image_url
    ? externalHttpUrl(place.cover_image_url)
    : (externalHttpUrl(place.photo?.thumbnailUrl) ?? externalHttpUrl(place.photo?.imageUrl));
  if (image && image.startsWith('https:') && !new URL(image).search) {
    embed.setThumbnail(image);
    const credited = !place.cover_image_url ? place.photo : null;
    const source = externalHttpUrl(credited?.sourceUrl) ?? externalHttpUrl(credited?.link);
    const credits = [credited?.creator, credited?.license]
      .filter(Boolean)
      .map((value) => text(value!, 80));
    if (source) credits.push(`[Source](${source})`);
    const credit = boundedLines(credits, 1000);
    if (credit) embed.addFields({ name: 'Photo', value: credit });
  }
  const href = placeLink(base, guild, place);
  return {
    embeds: [embed],
    components: href
      ? [new ActionRowBuilder<ButtonBuilder>().addComponents(openButton(href, 'Voir la fiche'))]
      : [],
    allowedMentions: { parse: [] },
  };
}
export function placeSearchReply(
  places: BotPlace[],
  guild: string,
  base: string,
  user: User,
): InteractionEditReplyOptions {
  if (places.length === 1) return placeReply(places[0]!, guild, base, user);
  const embed = travelEmbed('Aye Sir ! Voilà ce que j’ai trouvé.', user).setDescription(
    places.length
      ? places
          .map(
            (place) =>
              `${namedPlace(place, base, guild)}${place.location ? `\n${text(place.location, 90)}` : ''}`,
          )
          .join('\n\n')
      : 'Aucune fiche publiée ne correspond. Essaie un autre nom ou une autre ville !',
  );
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`n:place:${user.id}`)
    .setPlaceholder('Consulter une fiche')
    .addOptions(
      places.map((place) => ({
        label: clip(place.title, 100),
        value: place.id!,
        ...(place.location ? { description: clip(place.location, 100) } : {}),
      })),
    );
  return {
    embeds: [embed],
    components: places.length
      ? [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)]
      : [],
    allowedMentions: { parse: [] },
  };
}
