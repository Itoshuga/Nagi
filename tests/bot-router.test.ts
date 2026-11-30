import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { interactionInScope, routeInteraction } from '../apps/bot/src/handlers/router';
import type { CommandContext, NagiCommand } from '../apps/bot/src/types/command';
const require = createRequire(new URL('../apps/bot/package.json', import.meta.url));
const { Client, ChatInputCommandInteraction, AutocompleteInteraction } = require('discord.js');
const guild = '234567890123456789';
function fixture(autocomplete = false, registeredGuild?: string) {
  const client = new Client({ intents: [] });
  // A real discord.js interaction, including the valid omission of data.guild_id.
  const data = {
    id: '111111111111111111',
    application_id: '123456789012345678',
    type: autocomplete ? 4 : 2,
    token: 'synthetic-test-token',
    version: 1,
    locale: 'fr',
    guild_locale: 'fr',
    guild_id: guild,
    channel_id: '555555555555555555',
    app_permissions: '0',
    entitlements: [],
    authorizing_integration_owners: { '0': guild },
    context: 0,
    member: {
      user: { id: '222222222222222222', username: 'camille', discriminator: '0', avatar: null },
      roles: [],
      permissions: '0',
      joined_at: '2026-01-01T00:00:00Z',
      deaf: false,
      mute: false,
    },
    data: {
      id: '333333333333333333',
      name: 'trip',
      type: 1,
      ...(registeredGuild ? { guild_id: registeredGuild } : {}),
      options: [
        {
          type: 1,
          name: autocomplete ? 'show' : 'list',
          ...(autocomplete
            ? { options: [{ type: 3, name: 'voyage', value: 'Tokyo', focused: true }] }
            : {}),
        },
      ],
    },
  };
  const interaction = autocomplete
    ? new AutocompleteInteraction(client, data)
    : new ChatInputCommandInteraction(client, data);
  interaction.deferReply = vi.fn(async () => undefined);
  interaction.editReply = vi.fn(async () => undefined);
  interaction.reply = vi.fn(async () => undefined);
  interaction.respond = vi.fn(async () => undefined);
  const execute = vi.fn(async () => undefined),
    suggest = vi.fn(async () => [{ name: 'Tokyo', value: 'trip' }]);
  const command: NagiCommand = {
    name: 'trip',
    description: 'Travel',
    category: 'travel',
    isEnabled: true,
    isMaintenance: false,
    adminOnly: false,
    ownerOnly: false,
    ephemeral: false,
    requiresProfile: false,
    data: { toJSON: () => ({ name: 'trip', description: 'Travel' }) },
    execute,
    autocomplete: suggest,
  };
  const commands = new Map([['trip', command]]);
  const context = {
    client,
    db: {} as CommandContext['db'],
    applicationId: data.application_id,
    scope: `guild:${guild}`,
    appUrl: 'https://nagi.test',
  };
  return { interaction, execute, suggest, commands, context };
}
describe('Real Discord payload routing', () => {
  it('acknowledges a guild slash command whose registration guild is omitted', async () => {
    const f = fixture();
    expect(f.interaction.guildId).toBe(guild);
    expect(f.interaction.commandGuildId).toBeNull();
    await routeInteraction(f.interaction, f.commands, f.context, []);
    expect(f.interaction.deferReply).toHaveBeenCalledWith({});
    expect(f.execute).toHaveBeenCalledOnce();
  });
  it('answers autocomplete when only the interaction guild is provided', async () => {
    const f = fixture(true);
    expect(f.interaction.commandGuildId).toBeNull();
    await routeInteraction(f.interaction, f.commands, f.context, []);
    expect(f.interaction.respond).toHaveBeenCalledExactlyOnceWith([
      { name: 'Tokyo', value: 'trip' },
    ]);
    expect(f.suggest).toHaveBeenCalledOnce();
  });
  it('continues routing explicitly guild-registered commands', async () => {
    const f = fixture(false, guild);
    await routeInteraction(f.interaction, f.commands, f.context, []);
    expect(f.execute).toHaveBeenCalledOnce();
  });
  it('acknowledges another-guild rejection privately instead of silently timing out', async () => {
    const f = fixture();
    await routeInteraction(
      f.interaction,
      f.commands,
      { ...f.context, scope: 'guild:999999999999999999' },
      [],
    );
    expect(f.interaction.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: 64 }));
    expect(f.execute).not.toHaveBeenCalled();
    const auto = fixture(true);
    await routeInteraction(
      auto.interaction,
      auto.commands,
      { ...auto.context, scope: 'guild:999999999999999999' },
      [],
    );
    expect(auto.interaction.respond).toHaveBeenCalledExactlyOnceWith([]);
    expect(auto.suggest).not.toHaveBeenCalled();
  });
  it('keeps global installations usable while failing closed for an invalid scope', () => {
    expect(interactionInScope(guild, 'global')).toBe(true);
    expect(interactionInScope(null, 'global')).toBe(true);
    expect(interactionInScope(null, `guild:${guild}`)).toBe(false);
    expect(interactionInScope(guild, 'guild:invalid')).toBe(false);
  });
});
