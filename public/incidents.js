import { readRecords } from './appeals.js';
import { closeInTime, placeOf, timeOf } from './context.js';
import { describeAppeal, similarity } from './language.js';

const directoryHeader = 'category_id,category_name,department_id,department_name,responsibility';

export function readDepartments(source) {
  const rows = readRecords(source.replace(/^\uFEFF/u, ''));
  if (rows.next().value?.fields.join(',') !== directoryHeader) throw new Error('Invalid department directory header');

  const directory = new Map();
  for (const { fields } of rows) {
    const [category, categoryName, departmentId, departmentName, responsibility] = fields;
    if (fields.length !== 5 || fields.some((field) => !field.trim()) || directory.has(category)) {
      throw new Error('Invalid department directory row');
    }
    directory.set(category, { categoryName, departmentId, departmentName, responsibility });
  }
  return directory;
}

function routeFor(directory, category, symptom) {
  const department = directory.get(category);
  return department ? {
    departmentId: department.departmentId,
    departmentName: department.departmentName,
    responsibility: department.responsibility,
    manual: false,
    nextStep: symptom?.check ?? 'Уточните характер проблемы и передайте обращение для проверки.',
  } : {
    departmentId: null,
    departmentName: null,
    responsibility: null,
    manual: true,
    nextStep: 'Уточните симптом, время и место. Выберите подразделение по справочнику вручную.',
  };
}

function assessment(appeal, directory, result) {
  const classification = result?.error ? { category: 'classification_error' } : result?.classification;
  const description = describeAppeal(appeal, classification);
  const { category, symptom } = description;
  const categoryName = directory.get(category)?.categoryName ?? ({
    other: 'Другое',
    classification_error: 'Ошибка обработки Zukko',
  }[category] ?? 'Тема требует уточнения');
  const route = routeFor(directory, category, symptom);
  if (result?.error) route.nextStep = 'Повторите разбор обращения через Zukko.';
  return {
    id: appeal.id,
    ...description,
    categoryName,
    ...(result?.error && { classificationError: result.error }),
    place: placeOf(appeal, category),
    time: timeOf(appeal),
    route,
  };
}

const sharedServices = new Set(['ucomplex:unavailable', 'ucomplex:grades', 'ucomplex:upload', 'ucomplex:app', 'library:fulltext', 'library:catalog', 'student_support:requirements']);
const categoriesOutsideGroups = new Set(['unknown', 'other', 'classification_error']);
const noMatch = { score: 0, review: null };

function match(left, right) {
  if (!closeInTime(left.time, right.time)) return noMatch;

  const sameCategory = left.category === right.category && left.category !== 'unknown';
  const sameSymptom = Boolean(left.symptom && left.symptom.id === right.symptom?.id);
  const service = sameSymptom && sharedServices.has(left.symptom.id);
  const sameBuilding = Boolean(left.place.building && left.place.building === right.place.building);
  const sameRoom = Boolean(left.place.room && left.place.room === right.place.room);
  const sharedRooms = left.place.roomValues.filter((room) => right.place.roomValues.includes(room));
  const scheduleRooms = sameCategory && left.category === 'schedule' && sharedRooms.length >= 2;
  const samePlace = sameBuilding && (sameRoom || scheduleRooms);

  if (!service && left.place.building && right.place.building && !sameBuilding) return noMatch;
  if (!service && left.place.room && right.place.room && !sameRoom && !scheduleRooms) return noMatch;
  if (!service && left.place.floor && right.place.floor && left.place.floor !== right.place.floor) return noMatch;

  if (!sameCategory) {
    const serviceReport = left.category === 'ucomplex' ? left : right;
    const networkReport = serviceReport === left ? right : left;
    return samePlace && serviceReport.category === 'ucomplex' && networkReport.category === 'network'
      && !serviceReport.otherServicesWork && serviceReport.symptom?.id === 'ucomplex:unavailable'
      ? { score: 0, review: 'Уточните, открывались ли тогда другие сайты и каким подключением пользовался автор.' }
      : noMatch;
  }

  if (!sameSymptom && left.symptom && right.symptom) return noMatch;
  const wording = similarity(left.features, right.features);
  const sameSystem = service && (sameBuilding || (left.serviceNamed && right.serviceNamed)
    || ['ucomplex:grades', 'library:fulltext', 'library:catalog', 'student_support:requirements'].includes(left.symptom.id));
  if (sameSymptom && (samePlace || sameSystem) && !left.place.conflict && !right.place.conflict) {
    return { score: 2 + wording + (samePlace ? 1 : 0), review: null };
  }

  if (left.place.conflict || right.place.conflict) {
    return { score: 0, review: 'Уточните расхождение места между полями CSV и текстом обращения.' };
  }
  if (sameSymptom && (sameRoom || sameBuilding || wording >= 0.21)) {
    return { score: 0, review: sameBuilding ? 'Уточните аудиторию и подтвердите совпадение места.' : 'Уточните корпус и подтвердите совпадение места.' };
  }
  if (samePlace && (left.symptom || right.symptom)) {
    return { score: 0, review: 'Уточните конкретный симптом и подтвердите, что речь идёт об одном событии.' };
  }
  return noMatch;
}

function includeWaterReportsWithKnownFloor(groups, reports) {
  const grouped = new Set(groups.flat());
  const anchors = groups.filter(([first, ...others]) => first.symptom.id === 'water_supply:supply'
    && first.place.room && others.every((member) => member.place.room === first.place.room));
  const additionsByGroup = new Map(anchors.map((group) => [group, []]));

  for (const report of reports) {
    const { place } = report;
    if (grouped.has(report) || report.symptom?.id !== 'water_supply:supply' || report.time.exact === null
      || place.room || place.conflict || !place.building || !place.floor || !place.landmark) continue;

    // Use confirmed rooms as anchors, preserving ambiguity when a floor has several possible incidents.
    const candidates = anchors.filter((members) => members.every((member) => member.place.building === place.building
      && member.place.floor === place.floor && closeInTime(member.time, report.time)
      && (!member.place.landmark || member.place.landmark === place.landmark)));
    if (candidates.length === 1 && candidates[0].some((member) => member.place.landmark === place.landmark)) {
      additionsByGroup.get(candidates[0]).push(report);
    }
  }

  return groups.map((group) => {
    const additions = additionsByGroup.get(group) ?? [];
    return [...group, ...additions.filter((report) => additions.every((other) => closeInTime(report.time, other.time)))];
  });
}

function groupReports(reportsByDay) {
  const groups = [];
  for (const reports of reportsByDay.values()) {
    const members = new Map(reports.map((report) => [report, [report]]));
    const links = new Map(reports.map((report) => [report, new Set()]));
    const edges = [];
    for (let index = 0; index < reports.length; index += 1) {
      const left = reports[index];
      for (let otherIndex = index + 1; otherIndex < reports.length; otherIndex += 1) {
        const right = reports[otherIndex];
        const { score } = match(left, right);
        if (!score) continue;
        links.get(left).add(right);
        links.get(right).add(left);
        edges.push({ left, right, score });
      }
    }

    // Complete linkage prevents an intermediate report from joining two incompatible events.
    for (const { left, right } of edges.sort((a, b) => b.score - a.score)) {
      const first = members.get(left);
      const second = members.get(right);
      if (first === second || !first.every((a) => second.every((b) => links.get(a).has(b)))) continue;
      const merged = [...first, ...second];
      for (const report of merged) members.set(report, merged);
    }
    const confirmed = [...new Set(members.values())].filter((group) => group.length > 1);
    groups.push(...includeWaterReportsWithKnownFloor(confirmed, reports));
  }
  return groups;
}

function sharedPlace(members, field) {
  const first = members.find((member) => member.place[field]);
  if (!first || !members.every((member) => member.place[field] === first.place[field])) return null;
  return first.place[`${field}Label`];
}

function createGroup(members, index) {
  const [{ category, categoryName, symptom, route, time }] = members;
  const building = sharedPlace(members, 'building');
  const room = sharedPlace(members, 'room');
  const floor = members.every(({ place }) => place.floor === members[0].place.floor) ? members[0].place.floor : null;
  const ids = members.map(({ id }) => id);
  const place = { building, room, floor };
  const period = { day: time.day, reportedDates: [...new Set(members.map(({ time }) => time.reportedAt))].sort() };
  const roomDescription = /^\d/u.test(room ?? '') ? `аудитория ${room}` : room;
  const where = [building, roomDescription ?? (floor && `этаж ${floor}`)].filter(Boolean).join(', ');
  const reasons = [`Совпадает характер симптома. ${symptom.label}.`, `Обращения относятся к одному дню, ${time.day}.`];
  if (members.every((member) => member.time.exact !== null)) reasons.push('Указанное время обращений укладывается в два часа.');
  if (where) reasons.push(`Совпадает место. ${where}.`);
  if (!room && floor && symptom.id === 'water_supply:supply' && members.some(({ place }) => place.room)) {
    reasons.push('Для сообщения без помещения совпали этаж и ориентир, указанный в одном из связанных обращений.');
  }
  if (!room && category === 'schedule' && members.every(({ place }) => place.roomValues.length >= 2)) {
    reasons.push('Сообщения описывают расхождение между одними и теми же аудиториями.');
  }
  if (sharedServices.has(symptom.id)) reasons.push('Сообщения относятся к одной функции сервиса или одному порядку работы службы.');

  return {
    id: `group-${index + 1}`,
    category,
    categoryName,
    symptom,
    hypothesis: `Возможный общий инцидент. ${symptom.label}${where ? ` (${where})` : ''}.`,
    appealIds: ids,
    size: ids.length,
    place,
    period,
    reasons,
    evidence: members.map(({ id, excerpt, place, time }) => ({ id, excerpt, place, time })),
    verification: members.some((member) => member.time.exact === null)
      ? 'Подтвердите время начала сбоя и проверьте, относятся ли сообщения к одному событию.'
      : 'Подтвердите общий источник и время начала сбоя по связанным обращениям.',
    route,
  };
}

export function findIncidents(appeals, directory, classifications) {
  const unique = new Map();
  for (const appeal of appeals) {
    if (!unique.has(appeal.id)) unique.set(appeal.id, assessment(appeal, directory, classifications?.get(appeal.id)));
  }
  const reportsByDay = new Map();
  for (const report of [...unique.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    if (categoriesOutsideGroups.has(report.category)) continue;
    if (!reportsByDay.has(report.time.day)) reportsByDay.set(report.time.day, []);
    reportsByDay.get(report.time.day).push(report);
  }

  const memberLists = groupReports(reportsByDay);
  const groups = memberLists.map(createGroup);
  const groupByAppeal = new Map();
  const groupsByDay = new Map();
  for (const [index, group] of groups.entries()) {
    for (const id of group.appealIds) groupByAppeal.set(id, group.id);
    if (!groupsByDay.has(group.period.day)) groupsByDay.set(group.period.day, []);
    groupsByDay.get(group.period.day).push({ group, members: memberLists[index] });
  }

  const assessments = [...unique.values()].map(({ features, serviceNamed, otherServicesWork, ...report }) => {
    const groupId = groupByAppeal.get(report.id) ?? null;
    const candidates = [];
    let manualRoute = false;
    if (!groupId && !categoriesOutsideGroups.has(report.category)) {
      for (const { group, members } of groupsByDay.get(report.time.day) ?? []) {
        const comparisons = members.map((member) => match(unique.get(report.id), member));
        if (comparisons.every(({ score, review }) => score || review)) {
          const reason = comparisons.find(({ review }) => review)?.review ?? 'Уточните, к какой группе относится обращение.';
          candidates.push({ groupId: group.id, reason });
          if (report.category !== group.category) manualRoute = true;
        }
      }
    }
    if (manualRoute) report.route = routeFor(directory, 'unknown', null);
    return { ...report, groupId, candidates };
  });

  return { groups, assessments };
}
