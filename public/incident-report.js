import { columns, exportCsv } from './appeals.js';

const moscowDay = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric',
});
const moscowTime = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit',
});

function displayPeriod({ period, evidence }) {
  const day = period.day.split('-').reverse().join('.');
  const times = evidence.map(({ time }) => time.exact);
  if (!times.length || times.some((time) => time === null || moscowDay.format(time) !== day)) return day;

  const start = moscowTime.format(Math.min(...times));
  const end = moscowTime.format(Math.max(...times));
  return `${day} · ${start === end ? start : `${start}–${end}`}`;
}

export function createIncidentReport({ groups, assessments }) {
  const reviews = new Map(groups.map(({ id }) => [id, []]));
  let outsideGroups = 0;
  for (const { id, groupId, candidates } of assessments) {
    if (groupId) continue;
    outsideGroups += 1;
    for (const candidate of candidates) reviews.get(candidate.groupId).push({ id, reason: candidate.reason });
  }

  return {
    outsideGroups,
    groups: groups.map((group) => {
      const { building, room, floor } = group.place;
      const roomLabel = /^\d/u.test(room ?? '') ? `Ауд. ${room}` : room;
      return {
        ...group,
        placeLabel: [building, roomLabel ?? (floor && `Этаж ${floor}`)].filter(Boolean).join(' · ') || 'Нет общего места',
        periodLabel: displayPeriod(group),
        departmentLabel: group.route.departmentName ?? 'Уточнить вручную',
        reviews: reviews.get(group.id),
      };
    }),
  };
}

export function exportIncidents(groups) {
  return exportCsv(['hypothesis', 'appeal_count', 'appeal_ids', 'evidence', 'department', 'next_step'],
    groups.map((group) => [
      group.hypothesis, group.size, JSON.stringify(group.appealIds), group.reasons.join(' '),
      group.departmentLabel, group.route.nextStep,
    ]));
}

export function exportClassifiedAppeals(appeals, assessments) {
  return exportCsv([...columns, 'category_id', 'category', 'symptom_id', 'symptom', 'status', 'group_id', 'evidence'],
    appeals.map((appeal) => {
      const { category, categoryName, symptom, groupId, candidates, excerpt, zukkoStatus } = assessments.get(appeal.id);
      let status = 'ungrouped';
      if (groupId) status = 'grouped';
      else if (zukkoStatus === 'unavailable') status = 'error';
      else if (zukkoStatus === 'pending') status = 'pending';
      else if (category === 'unknown' || zukkoStatus === 'review' || candidates.length) status = 'review';
      return [...columns.map((column) => appeal[column]), category, categoryName, symptom?.id, symptom?.label, status, groupId, excerpt];
    }));
}
