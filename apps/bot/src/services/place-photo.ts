import { Buffer } from 'node:buffer';
import { AttachmentBuilder, EmbedBuilder, type InteractionEditReplyOptions } from 'discord.js';
import type { BotPlace, NagiDatabase } from '@nagi/database';

/** Reuse the published entry's uploaded cover without publishing a storage URL.
 * A missing image never triggers a discovery provider. */
export async function attachPlacePhoto(
  db: NagiDatabase,
  place: BotPlace,
  payload: InteractionEditReplyOptions,
) {
  const match = /^\/app\/catalog-cover\/entries\/([a-f0-9-]{36})\/([a-f0-9-]{36})$/.exec(
    place.cover_image_url ?? '',
  );
  if (!match || match[1] !== place.id) return payload;
  try {
    const result = await db.storage
      .from('destination-covers')
      .download(`entries/${match[1]}/${match[2]}.webp`);
    if (result.error || !result.data || result.data.size > 8 * 1024 * 1024) return payload;
    const image = new AttachmentBuilder(Buffer.from(await result.data.arrayBuffer()), {
      name: 'nagi-place.webp',
    });
    const embed = payload.embeds?.[0];
    if (embed instanceof EmbedBuilder) embed.setThumbnail('attachment://nagi-place.webp');
    return { ...payload, attachments: [], files: [image] };
  } catch {
    return payload;
  }
}
