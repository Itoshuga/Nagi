import type { AutocompleteInteraction } from 'discord.js';
import { clip } from '../embeds/travel';
import { resolveTrip, travelService } from './travel';
import type { CommandContext } from '../types/command';

export async function travelAutocomplete(
  interaction: AutocompleteInteraction,
  context: CommandContext,
  signal: AbortSignal,
) {
  const focus = interaction.options.getFocused(true),
    query = String(focus.value);
  const service = travelService(interaction, context);
  if (focus.name === 'voyage') {
    const { rows } = await service.trips(query, 0, 25, signal);
    return rows.map((trip) => ({
      name: clip(
        `${clip(trip.title, 65)}${trip.start_date ? ' · ' + trip.start_date : ''} · ${trip.id.slice(0, 8)}`,
        100,
      ),
      value: trip.id,
    }));
  }
  if (focus.name === 'jour') {
    const trip = interaction.options.getString('voyage');
    if (!trip) return [];
    const plan = await resolveTrip(service, trip, signal);
    return [
      { name: 'À organiser', value: 'pending' },
      ...plan.days.map((day, index) => ({
        name: clip(
          `Jour ${index + 1}${day.date ? ' · ' + day.date : ''}${day.title ? ' · ' + day.title : ''}`,
          100,
        ),
        value: day.id,
      })),
    ]
      .filter((day) =>
        /^\d+$/.test(query.trim())
          ? day.name.startsWith(`Jour ${query.trim()}`)
          : day.name.toLocaleLowerCase('fr').includes(query.toLocaleLowerCase('fr')),
      )
      .slice(0, 25);
  }
  if (focus.name === 'ville' || focus.name === 'categorie') {
    const rows = await service.options(
      focus.name === 'ville' ? 'cities' : 'categories',
      query,
      signal,
    );
    return rows.map((row) => ({ name: clip(row.name, 100), value: row.id }));
  }
  if (focus.name === 'lieu' || /^lieu[1-5]$/.test(focus.name) || focus.name === 'recherche') {
    const places = await service.places(query, { limit: 25 }, signal);
    return places.map((place) => ({
      name: clip(`${place.title}${place.location ? ' · ' + place.location : ''}`, 100),
      value: place.id!,
    }));
  }
  return [];
}
