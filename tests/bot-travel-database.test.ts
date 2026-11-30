import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
const db = new PGlite({ extensions: { pg_trgm } });
const app = '123456789012345678',
  guild = '234567890123456789',
  otherGuild = '345678901234567890';
const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const trip = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  otherTrip = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const country = '11111111-1111-4111-8111-111111111111',
  city = '22222222-2222-4222-8222-222222222222';
const entry = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  draft = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const discordA = '111111111111111111',
  discordB = '222222222222222222';
let firstDay: string;
async function scalar<T = unknown>(sql: string, args?: unknown[]) {
  return (await db.query<{ value: T }>(sql, args)).rows[0]!.value;
}
async function service() {
  await db.exec(
    "reset role;set local role service_role;set local request.jwt.claim.role='service_role';set local request.jwt.claim.sub=''",
  );
}
async function call<T = unknown>(
  action: string,
  data: Record<string, unknown> = {},
  discord = discordB,
  server = guild,
  application = app,
  permissions = '0',
) {
  return scalar<T>('select public.bot_command($1,$2,$3,$4,$5,$6::jsonb) as value', [
    application,
    server,
    discord,
    permissions,
    action,
    JSON.stringify(data),
  ]);
}
async function fails(work: () => Promise<unknown>, pattern: RegExp) {
  await db.exec('savepoint expected_failure');
  try {
    await expect(work()).rejects.toThrow(pattern);
  } finally {
    await db.exec('rollback to savepoint expected_failure;release savepoint expected_failure');
  }
}
beforeAll(async () => {
  await db.exec(await readFile(new URL('../scripts/qa/trips/auth.sql', import.meta.url), 'utf8'));
  const dir = new URL('../supabase/migrations/', import.meta.url);
  for (const file of (await readdir(dir)).filter((name) => name.endsWith('.sql')).sort())
    await db.exec(await readFile(new URL(file, dir), 'utf8'));
  await db.exec(`insert into auth.users(id) values('${a}'),('${b}');
    insert into public.profiles(id,discord_id,username,display_name,role) values('${a}','${discordA}','camille','Camille','admin'),('${b}','${discordB}','haru','Haru','user');`);
  await db.query('select public.reconcile_discord_guilds($1,$2)', [
    app,
    JSON.stringify([
      { id: guild, name: 'Our guild' },
      { id: otherGuild, name: 'Other guild' },
    ]),
  ]);
  await db.exec(`insert into public.countries(id,name,slug,iso_code,is_published) values('${country}','Japon','japon','JP',true);
    insert into public.cities(id,country_id,name,slug,is_published) values('${city}','${country}','Tokyo','tokyo',true);
    insert into public.entries(id,city_id,category_id,title,slug,published) select '${entry}','${city}',id,'Café du voyage','cafe',true from public.categories where slug='tourisme';
    insert into public.entries(id,city_id,category_id,title,slug,published) select '${draft}','${city}',id,'Secret draft','draft',false from public.categories where slug='tourisme';
    insert into public.trips(id,guild_id,title,created_by,start_date,end_date,timezone) values('${trip}','${guild}','Tokyo ensemble','${a}',current_date,current_date+2,'UTC'),('${otherTrip}','${otherGuild}','Private other trip','${a}',current_date,current_date+2,'UTC');`);
  firstDay = await scalar<string>(
    `select id as value from public.trip_days where trip_id='${trip}' order by day_number limit 1`,
  );
  await db.exec(`insert into public.trip_items(id,trip_id,trip_day_id,entry_id,added_by,sort_order,start_time,estimated_duration_minutes) values('12121212-1212-4212-8212-121212121212','${trip}','${firstDay}','${entry}','${a}',1024,'09:00',60);
    insert into public.trip_item_stops(trip_item_id,entry_id,added_by,sort_order,duration_minutes) values('12121212-1212-4212-8212-121212121212','${entry}','${a}',1024,15);`);
}, 60000);
beforeEach(async () => {
  await db.exec('begin');
  await service();
});
afterEach(async () => {
  await db.exec('rollback');
});
afterAll(async () => {
  await db.close();
});

describe('Discord service bridge and publication boundaries', () => {
  it('is unavailable to browser roles and anonymous callers', async () => {
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`reset role;set local role ${role};set local request.jwt.claim.role='${role}'`);
      await fails(() => call('trips'), /permission denied/);
    }
  });
  it('requires a linked profile, installed application and valid Discord permissions', async () => {
    await fails(() => call('trips', {}, '333333333333333333'), /bot_profile_required/);
    await fails(
      () => call('trips', {}, discordB, guild, '999999999999999999'),
      /bot_guild_forbidden/,
    );
    await fails(() => call('trips', {}, discordB, guild, app, 'forged'), /bot_context_invalid/);
    await db.exec(
      `reset role;update public.discord_guilds set bot_present=false where id='${guild}'`,
    );
    await service();
    await fails(() => call('trips'), /bot_guild_forbidden/);
  });
  it('lists only the current server and refuses a trip or day from another server', async () => {
    const listed = await call<{ rows: { id: string }[]; total: number }>('trips');
    expect(listed.total).toBe(1);
    expect(listed.rows[0]!.id).toBe(trip);
    await fails(() => call('plan', { trip: otherTrip }), /bot_trip_unavailable/);
    const foreignDay = await scalar<string>(
      `select id as value from public.trip_days where trip_id='${otherTrip}' limit 1`,
    );
    await fails(
      () =>
        call('add', {
          trip,
          entry,
          day: foreignDay,
          request: '12345678-1234-4234-8234-123456789012',
        }),
      /trip_day|foreign key|trip_patch/,
    );
  });
  it('attests one membership without deleting another server and restores JWT identity', async () => {
    await call('trips', {}, discordB, otherGuild);
    await call('trips');
    expect(await scalar('select auth.role() as value')).toBe('service_role');
    expect(await scalar('select auth.uid() as value')).toBeNull();
    await db.exec(
      `set local request.jwt.claims='{"sub":"${a}","role":"service_role","preserved":"yes"}'`,
    );
    await call('trips');
    expect(await scalar("select current_setting('request.jwt.claims')::jsonb as value")).toEqual({
      sub: a,
      role: 'service_role',
      preserved: 'yes',
    });
    await db.exec('reset role');
    expect(
      await scalar(
        `select count(*)::integer as value from private.guild_memberships where user_id='${b}'`,
      ),
    ).toBe(2);
  });
  it('returns published catalogue only, including for a global Nagi admin', async () => {
    const rows = await call<{ id: string }[]>('places', { query: 'cafe' }, discordA);
    expect(rows.map((row) => row.id)).toEqual([entry]);
    await fails(() => call('place', { id: draft }, discordA), /bot_place_unavailable/);
    expect(await call('places', { query: '%' })).toEqual([]);
    expect(await call('random', { city: '33333333-3333-4333-8333-333333333333' })).toEqual([]);
    for (const table of ['countries', 'cities', 'categories']) {
      await db.exec('reset role');
      const column = table === 'categories' ? 'is_enabled' : 'is_published';
      await db.exec(`update public.${table} set ${column}=false`);
      await service();
      expect(await call('places')).toEqual([]);
      await db.exec('reset role');
      await db.exec(`update public.${table} set ${column}=true`);
      await service();
    }
  });
  it('returns nested stops and user-authored external names without a provider lookup', async () => {
    await db.exec(
      `reset role;insert into public.trip_items(trip_id,trip_day_id,source,external_place_id,external_query,added_by,sort_order) values('${trip}','${firstDay}','mapbox','mapbox:123','Sensō-ji','${a}',2048)`,
    );
    await service();
    const plan = await call<{
      items: { entry: { title: string }; stops: unknown[] }[];
      days: unknown[];
    }>('plan', { trip });
    expect(plan.days).toHaveLength(3);
    expect(plan.items[0]!.stops).toHaveLength(1);
    expect(plan.items[1]!.entry.title).toBe('Sensō-ji');
    await db.exec(`reset role;update public.entries set published=false where id='${entry}'`);
    await service();
    const hidden = await call<typeof plan>('plan', { trip });
    expect(hidden.items[0]!.entry).toBeNull();
  });
});
describe('Cached catalogue photography', () => {
  it('reuses only approved available photos and respects explicit fallback and exclusions', async () => {
    await db.exec(`reset role;
      insert into public.image_galleries(cache_key,place_source,place_id) values(repeat('b',64),'nagi','${entry}');
      insert into public.external_images(id,provider,source_id,metadata) values('11112222-1111-4111-8111-111111111111','wikimedia','File:BotPhoto.jpg',
        '{"imageUrl":"https://upload.wikimedia.org/qa.jpg","thumbnailUrl":"https://upload.wikimedia.org/qa-thumb.jpg","sourceUrl":"https://commons.wikimedia.org/wiki/File:BotPhoto.jpg","license":"CC BY","licenseUrl":"https://creativecommons.org/licenses/by/4.0/","creator":"Photographer"}');
      insert into public.image_candidates(id,gallery_key,url_key,photo_id,title,metadata,rights_status) select '11113333-1111-4111-8111-111111111111',repeat('b',64),repeat('c',64),id,'Bot photo',metadata,'open_license' from public.external_images where source_id='File:BotPhoto.jpg';`);
    await service();
    expect(await call('place', { id: entry })).toMatchObject({
      photo: { creator: 'Photographer', imageUrl: 'https://upload.wikimedia.org/qa.jpg' },
    });
    await db.exec(
      `reset role;update public.image_candidates set is_excluded=true where gallery_key=repeat('b',64)`,
    );
    await service();
    expect(await call('place', { id: entry })).toMatchObject({ photo: null });
    await db.exec(`reset role;update public.image_candidates set is_excluded=false where gallery_key=repeat('b',64);
      insert into public.place_image_assignments(entry_id,mode,assigned_by) values('${entry}','fallback','${a}')`);
    await service();
    expect(await call('place', { id: entry })).toMatchObject({ photo: null });
  });
});
describe('Shared planner mutations from Discord', () => {
  it('adds an independent occurrence, preserves its author and emits the existing sync revision', async () => {
    const request = '12345678-1234-4234-8234-123456789012';
    await call('add', { trip, entry, day: firstDay, request });
    await call('add', { trip, entry, day: firstDay, request });
    const plan = await call<{
      items: { id: string; start_time: null; stops: unknown[] }[];
      version: number;
    }>('plan', { trip });
    expect(plan.items).toHaveLength(2);
    expect(plan.version).toBeGreaterThan(0);
    expect(plan.items.find((item) => item.id === request)).toMatchObject({
      start_time: null,
      stops: [],
    });
    expect(
      await scalar(`select added_by as value from public.trip_items where id='${request}'`),
    ).toBe(b);
    await call('add', { trip, entry, request: '12345678-1234-4234-8234-123456789013' });
    expect(
      await scalar(
        `select trip_day_id as value from public.trip_items where id='12345678-1234-4234-8234-123456789013'`,
      ),
    ).toBeNull();
  });
  it('respects organizer-only editing and refuses unpublished entries', async () => {
    await db.exec(
      `reset role;update public.trips set collaboration_mode='organizers_only' where id='${trip}'`,
    );
    await service();
    await fails(
      () => call('add', { trip, entry, request: '12345678-1234-4234-8234-123456789012' }),
      /bot_edit_forbidden/,
    );
    await call('add', { trip, entry, request: '12345678-1234-4234-8234-123456789012' }, discordA);
    await fails(
      () =>
        call(
          'add',
          { trip, entry: draft, request: '12345678-1234-4234-8234-123456789013' },
          discordA,
        ),
      /trip_entry|trip_place/,
    );
  });
});
describe('Durable daily reminders', () => {
  async function enable() {
    const time = await scalar<string>("select to_char(now(),'HH24:MI') as value");
    await call('reminder', { trip, action: 'on', channel: '555555555555555555', time }, discordA);
  }
  async function claim() {
    return scalar<{ id: string; token: string; trip: string; configuration_at: string }[]>(
      'select public.claim_bot_reminders($1) as value',
      [app],
    );
  }
  it('allows only trip organizers and validates local time', async () => {
    await fails(
      () => call('reminder', { trip, action: 'on', time: '09:00', channel: '555555555555555555' }),
      /bot_manage_forbidden/,
    );
    await fails(
      () =>
        call(
          'reminder',
          { trip, action: 'on', time: '25:00', channel: '555555555555555555' },
          discordA,
        ),
      /bot_time_invalid/,
    );
    await enable();
    expect(await call('reminder', { trip, action: 'status' }, discordA)).toMatchObject({
      enabled: true,
      timezone: 'UTC',
      channel: '555555555555555555',
    });
  });
  it('claims a local day once and completes only with the correct claim token', async () => {
    await enable();
    const jobs = await claim();
    expect(jobs).toHaveLength(1);
    expect(await claim()).toEqual([]);
    const job = jobs[0]!;
    await scalar('select public.finish_bot_reminder($1,$2,$3,$4) as value', [
      job.id,
      '99999999-9999-4999-8999-999999999999',
      'sent',
      '123',
    ]);
    expect(await call('reminder', { trip, action: 'status' }, discordA)).toMatchObject({
      last: { status: 'sending' },
    });
    await scalar('select public.finish_bot_reminder($1,$2,$3,$4) as value', [
      job.id,
      job.token,
      'sent',
      '123',
    ]);
    expect(await claim()).toEqual([]);
    expect(await call('reminder', { trip, action: 'status' }, discordA)).toMatchObject({
      last: { status: 'sent' },
    });
  });
  it('cancels a claimed configuration after disabling or changing it', async () => {
    await enable();
    const [job] = await claim();
    expect(job).toBeDefined();
    await call('reminder', { trip, action: 'off' }, discordA);
    expect(
      await call(
        'reminder_delivery',
        { trip, channel: '555555555555555555', configuration_at: job!.configuration_at },
        discordA,
      ),
    ).toBeNull();
    expect(await claim()).toEqual([]);
  });
  it('does not publish cancelled trips, another scope or days outside the catch-up window', async () => {
    await enable();
    expect(
      await scalar('select public.claim_bot_reminders($1,$2) as value', [app, otherGuild]),
    ).toEqual([]);
    await db.exec(`reset role;update public.trips set status='cancelled' where id='${trip}'`);
    await service();
    expect(await claim()).toEqual([]);
    await db.exec(
      `reset role;update public.trips set status='planned' where id='${trip}';update private.bot_trip_reminders set local_time=(now()-interval '3 hours')::time`,
    );
    await service();
    expect(await claim()).toEqual([]);
  });
  it('marks interrupted deliveries uncertain without retrying the same day', async () => {
    await enable();
    const [job] = await claim();
    await db.exec(
      `reset role;update private.bot_reminder_deliveries set created_at=now()-interval '6 minutes' where id='${job!.id}'`,
    );
    await service();
    expect(await claim()).toEqual([]);
    expect(await call('reminder', { trip, action: 'status' }, discordA)).toMatchObject({
      last: { status: 'unknown', error: 'worker_interrupted' },
    });
  });
});
