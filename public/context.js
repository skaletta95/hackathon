import { appealDescription, normalize } from './language.js';
import { campusBuildingNumber, campusLocation, campusLocationName, campusPoint, reportedCampus } from './campus.js';

const ordinals = [
  /^(?:перв|1(?:-|$))/u, /^(?:втор|2(?:-|$))/u, /^(?:трет|3(?:-|$))/u,
  /^(?:четверт|4(?:-|$))/u, /^(?:пят|5(?:-|$))/u, /^(?:шест|6(?:-|$))/u,
  /^(?:седьм|7(?:-|$))/u, /^(?:восьм|8(?:-|$))/u, /^(?:девят|9(?:-|$))/u, /^(?:десят|10(?:-|$))/u,
];
const ordinal = '(?:\\d+(?:-[а-я]+)?|перв[а-я]+|втор[а-я]+|трет[а-я]+|четверт[а-я]+|пят[а-я]+|шест[а-я]+|седьм[а-я]+|восьм[а-я]+|девят[а-я]+|десят[а-я]+)';
const buildingMention = new RegExp(`(?<![а-я\\d])(?:(${ordinal})\\s+корпус[а-я]*|корпус[а-я]*\\s*(?:№\\s*)?(${ordinal})(?![а-я\\d]))`, 'gu');
const mainBuildingMention = /(?<![а-я\d])(?:(стар[а-я]*\s+главн[а-я]+)(?:\s+корпус[а-я]*)?|главн[а-я]+\s+корпус[а-я]*)(?![а-я\d])/gu;
const medicalBuildingMention = /(?<![а-я\d])(?:мединститут[а-я]*|медицинск[а-я]+\s+(?:институт|корпус)[а-я]*|(?:в|из|у|возле)\s+мед(?:е|а|у)?)(?![а-я\d])/u;
const campusMention = /(?<![а-я\d])учебн[а-я]+\s+кампус[а-я]*(?![а-я\d])/u;
const dormMention = new RegExp(`(?<![а-я\\d])(?:(${ordinal})\\s+общежити[а-я]*|общежити[а-я]*\\s*(?:№\\s*)?(${ordinal})(?![а-я\\d]))`, 'gu');
const floorMention = new RegExp(`(?<![а-я\\d])(?:(${ordinal})\\s+этаж[а-я]*|этаж\\s*(?:№\\s*)?(\\d+)(?![а-я\\d]))`, 'gu');
const roomMention = /(?<![а-я\d])(?:аудитори[а-я]*|ауд\.|кабинет[а-я]*|каб\.|в)\s*(?:№\s*)?(\d{2,4}[а-яa-z]?)(?![а-яa-z\d:]|[.]\d|(?:-[а-я]+)?\s+этаж|\s+(?:корпус|общежити))|(?<![\d:])(\d{2,4})-(?:я|й|ю|ой)(?![а-я]|\s+этаж)/gu;

function numberKey(value) {
  if (/^\d+/u.test(value)) return value.match(/^\d+/u)[0].replace(/^0+(?=\d)/u, '');
  const index = ordinals.findIndex((form) => form.test(value));
  return index < 0 ? value : String(index + 1);
}

function numberedBuildingKey(value) {
  const number = numberKey(value);
  return campusBuildingNumber(campusLocation(number)) ?? number;
}

function buildingKey(value) {
  const building = normalize(value).trim();
  const numbered = /^(?:корпус\s*(?:№\s*)?)?(\d+(?:-[а-я]+)?)$/u.exec(building);
  if (numbered) return numberedBuildingKey(numbered[1]);
  const dormitory = [...building.matchAll(dormMention)][0];
  if (dormitory) return `общежитие ${numberKey(dormitory[1] ?? dormitory[2])}`;
  const corpus = [...building.matchAll(buildingMention)][0];
  if (corpus) return numberedBuildingKey(corpus[1] ?? corpus[2]);
  return building;
}

function roomKey(value) {
  return normalize(value).trim().replace(/^(?:аудитори[яи]|ауд\.|кабинет|каб\.)\s*(?:№\s*)?(?=\d)/u, '')
    .replace(/^лаборатори[яи]\s+/u, 'лаб. ')
    .replace(/^0+(?=\d)/u, '');
}

export function placeOf(appeal, category) {
  const text = normalize(appealDescription(appeal));
  const buildings = [
    ...[...text.matchAll(buildingMention)].map((match) => numberedBuildingKey(match[1] ?? match[2])),
    ...[...text.matchAll(mainBuildingMention)].map(([, old]) => old ? '4' : '1'),
    ...[...text.matchAll(dormMention)].map((match) => `общежитие ${numberKey(match[1] ?? match[2])}`),
  ];
  if (medicalBuildingMention.test(text)) buildings.push('medical');
  if (campusMention.test(text)) buildings.push('yashina');
  const rooms = [...text.matchAll(roomMention)].map((match) => roomKey(match[1] ?? match[2]));
  if (category === 'schedule') {
    for (const [, number] of text.matchAll(/объявлени.{0,15}номером\s+(\d{2,4})(?!\d)/gu)) rooms.push(numberKey(number));
  }
  const campus = reportedCampus(appeal);
  const mentioned = new Set(buildings);
  const [soleMention] = mentioned;
  const inferredCampus = campusLocation(soleMention) ?? soleMention;
  const narrowedCampus = mentioned.size === 1 && campus && campus !== inferredCampus && campusPoint(inferredCampus) === campus;
  const reportedBuilding = narrowedCampus ? null : campusBuildingNumber(campus) ?? campus ?? (appeal.building ? buildingKey(appeal.building) : null);
  const reportedRoom = appeal.room ? roomKey(appeal.room) : null;
  if (category === 'student_records' && (!reportedRoom || /^(?:кабинет|окно) выдачи$/u.test(reportedRoom))
    && /(?:окно|кабинет).{0,18}выдач[аи]|готов[а-я]+ справк.{0,30}(?:отдава|выдава)/u.test(text)) {
    rooms.push('кабинет выдачи');
  }
  const roomForMatching = category === 'student_records' && reportedRoom === 'окно выдачи' ? 'кабинет выдачи' : reportedRoom;
  const buildingValues = new Set([reportedBuilding, ...buildings].filter(Boolean));
  const roomValues = new Set([roomForMatching, ...rooms].filter(Boolean));
  const floorValues = new Set([...`${text} ${reportedRoom ?? ''}`.matchAll(floorMention)]
    .map((match) => numberKey(match[1] ?? match[2])));
  const landmarks = new Set([...`${text} ${reportedRoom ?? ''}`.matchAll(/(?:^|\s)(?:у|возле|около|рядом с) (лестниц|лифт|вход)[а-я]*(?![а-я])/gu)]
    .map((match) => match[1]));
  const building = reportedBuilding ?? (buildingValues.size === 1 ? buildings[0] : null);
  const room = roomForMatching ?? (roomValues.size === 1 ? rooms[0] : null);
  const buildingLabel = /^\d+$/u.test(building ?? '') ? `Корпус ${building}` : campusLocationName(building) ?? (appeal.building || building);
  const floor = floorValues.size === 1 ? [...floorValues][0] : null;
  return {
    building,
    room,
    floor,
    landmark: landmarks.size === 1 ? [...landmarks][0] : null,
    buildingLabel,
    roomLabel: appeal.room || room,
    buildingFromText: Boolean((narrowedCampus || !appeal.building) && building),
    roomFromText: Boolean(!appeal.room && room),
    roomValues: [...roomValues],
    conflict: buildingValues.size > 1 || (category !== 'schedule' && (roomValues.size > 1 || floorValues.size > 1)),
  };
}

const minute = 60 * 1000;
const day = 24 * 60 * minute;
const campusOffset = 3 * 60 * minute;

export function timeOf(appeal) {
  const text = normalize(appeal.text);
  const reportedTime = appeal.date.includes('T') ? Date.parse(appeal.date) : null;
  const reportedDay = Number.isFinite(reportedTime)
    ? new Date(reportedTime + campusOffset).toISOString().slice(0, 10) : appeal.date.slice(0, 10);
  const yesterday = /^вчера(?:\s|,)/u.test(text);
  const eventDay = yesterday ? new Date(Date.parse(reportedDay) - day).toISOString().slice(0, 10) : reportedDay;
  const clock = /(?:^|\s)(?:около|примерно в|с|в) ([01]?\d|2[0-3]):([0-5]\d)(?!\d)/u.exec(text);
  const exact = clock
    ? Date.parse(`${eventDay}T${clock[1].padStart(2, '0')}:${clock[2]}:00+03:00`)
    : yesterday ? null : reportedTime;
  return { day: eventDay, exact, fromText: Boolean(clock || yesterday), reportedAt: appeal.date };
}

export function closeInTime(left, right) {
  return left.day === right.day && (left.exact === null || right.exact === null || Math.abs(left.exact - right.exact) <= 120 * minute);
}
