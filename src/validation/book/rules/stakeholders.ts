import type { Book } from '../book';
import { compareText, groupBy, pushTo } from '../collections';
import { textOf, textsOf, type BookRecord } from '../records';
import type { Reporter } from '../report';

/** What a stakeholder says of itself today, against the events that changed it. */
export function checkStakeholders(book: Book, report: Reporter): void {
  const eventsOf = (type: string): Map<string, BookRecord[]> =>
    groupBy(
      book.ofType(type).filter(({ date }) => date !== undefined),
      ({ data }) => textOf(data, 'stakeholder_id')
    );
  const [statuses, relationships] = [eventsOf('CE_STAKEHOLDER_STATUS'), eventsOf('CE_STAKEHOLDER_RELATIONSHIP')];
  for (const stakeholder of book.ofType('STAKEHOLDER')) {
    checkStatus(stakeholder, statuses.get(stakeholder.id) ?? [], report);
    checkRelationships(stakeholder, relationships.get(stakeholder.id) ?? [], report);
  }
  for (const events of relationships.values()) checkUnchanged(events, report);
}

/** What an event does to a relationship: OCF allows one that starts and ends the same, which says nothing. */
function effectOn(relationship: string, { data }: BookRecord): 'started' | 'ended' | undefined {
  const started = textOf(data, 'relationship_started') === relationship;
  const ended = textOf(data, 'relationship_ended') === relationship;
  return started === ended ? undefined : started ? 'started' : 'ended';
}

/** Events that start what had already started, end what had already ended, or start and end the same. */
function checkUnchanged(events: readonly BookRecord[], report: Reporter): void {
  const add = (record: BookRecord, relationship: string, words: string, others: readonly BookRecord[] = []): void => {
    report.add('relationship_unchanged', {
      record,
      message: `${record.subject} ${words}`,
      recordIds: [record.id, ...others.map(({ id }) => id)],
      details: { relationship },
    });
  };
  for (const relationship of new Set(events.flatMap(relationshipsOf))) {
    const named = events.filter((event) => relationshipsOf(event).includes(relationship));
    const days = [...groupBy(named, ({ date }) => date)].sort(([a], [b]) => compareText(a, b));
    let earlier: BookRecord | undefined;
    for (const [, sameDay] of days) {
      // OCF does not order events of one day, so what several did to a relationship is not known.
      const [event, other] = sameDay;
      const known = event !== undefined && other === undefined;
      const effect = known ? effectOn(relationship, event) : undefined;
      if (known && effect === undefined) add(event, relationship, `starts and ends the relationship ${relationship}`);
      if (known && effect !== undefined && earlier !== undefined && effectOn(relationship, earlier) === effect) {
        add(event, relationship, `says that ${relationship} ${effect}, as ${earlier.subject} already did`, [earlier]);
      }
      earlier = effect === undefined ? undefined : event;
    }
  }
}

const relationshipsOf = ({ data }: BookRecord): string[] => [
  ...new Set(
    [textOf(data, 'relationship_started'), textOf(data, 'relationship_ended')].filter((one) => one !== undefined)
  ),
];

/** The last event, or `undefined` when several share its day: OCF does not say in what order. */
function lastOf(events: readonly BookRecord[]): BookRecord | undefined {
  const [last, other] = [...events].sort((a, b) => compareText(b.date ?? '', a.date ?? ''));
  return last?.date === other?.date ? undefined : last;
}

function checkStatus(stakeholder: BookRecord, events: readonly BookRecord[], report: Reporter): void {
  const current = textOf(stakeholder.data, 'current_status');
  const last = lastOf(events);
  const expected = last === undefined ? undefined : textOf(last.data, 'new_status');
  if (last === undefined || current === undefined || expected === undefined || current === expected) return;
  report.add('current_status_differs', {
    record: stakeholder,
    message: `${stakeholder.subject} has the current_status ${current}, but ${last.subject} set ${expected} on ${last.date}`,
    recordIds: [stakeholder.id, last.id],
    details: { current, expected },
  });
}

function checkRelationships(stakeholder: BookRecord, events: readonly BookRecord[], report: Reporter): void {
  const { data } = stakeholder;
  const isListed = Array.isArray(data.current_relationships);
  const single = textOf(data, 'current_relationship');
  if (events.length === 0 || (!isListed && single === undefined)) return;
  const current = new Set([...textsOf(data, 'current_relationships'), ...(single === undefined ? [] : [single])]);
  const changes = new Map<string, BookRecord[]>();
  for (const event of events) {
    const named = [textOf(event.data, 'relationship_started'), textOf(event.data, 'relationship_ended')];
    for (const relationship of new Set(named)) if (relationship !== undefined) pushTo(changes, relationship, event);
  }
  const wrong: Array<{ relationship: string; event: BookRecord; words: string }> = [];
  for (const [relationship, all] of changes) {
    const event = lastOf(all);
    const started = event !== undefined && textOf(event.data, 'relationship_started') === relationship;
    const ended = event !== undefined && textOf(event.data, 'relationship_ended') === relationship;
    if (event === undefined || started === ended || started === current.has(relationship)) continue;
    // The single field of older versions has no room for a second relationship.
    if (started && !isListed) continue;
    wrong.push({ relationship, event, words: started ? 'started' : 'ended' });
  }
  if (wrong.length === 0) return;
  const words = wrong.map((one) => `${one.relationship} ${one.words} on ${one.event.date}`).join(' and ');
  report.add('current_relationship_differs', {
    record: stakeholder,
    message: `${stakeholder.subject} has the current relationships ${[...current].join(', ') || '(none)'}, but ${words}`,
    recordIds: [stakeholder.id, ...new Set(wrong.map(({ event }) => event.id))],
    details: { current: [...current], relationships: wrong.map(({ relationship }) => relationship) },
  });
}
