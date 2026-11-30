/** Unscheduled occurrences stay with their next timed neighbour, as in the planner. */
export function chronologicalTripItems<
  T extends { id: string; sort_order: number; start_time: string | null },
>(items: readonly T[]): T[] {
  const minutes = (time: string | null) =>
    time ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) : 1440;
  if (items.some((item) => !Number.isFinite(item.sort_order)))
    return [...items].sort((a, b) => minutes(a.start_time) - minutes(b.start_time));
  const positioned = [...items].sort((a, b) => a.sort_order - b.sort_order);
  const groups = new Map<string | null, T[]>();
  let anchor: string | null = null;
  for (let i = positioned.length - 1; i >= 0; i--) {
    const item = positioned[i]!;
    if (item.start_time) anchor = item.id;
    else {
      const group = groups.get(anchor) ?? [];
      group.push(item);
      groups.set(anchor, group);
    }
  }
  for (const group of groups.values()) group.reverse();
  return [
    ...positioned
      .filter((item) => item.start_time)
      .sort((a, b) => minutes(a.start_time) - minutes(b.start_time))
      .flatMap((item) => [...(groups.get(item.id) ?? []), item]),
    ...(groups.get(null) ?? []),
  ];
}
