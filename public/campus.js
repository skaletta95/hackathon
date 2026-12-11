import { normalize } from './language.js';

export const allSites = 'all';
export const needsLocation = { id: 'outside', name: 'Уточнить место' };

const campusSites = [
  {
    id: 'sheripova', name: 'Главные корпуса', address: 'ул. А. Шерипова, 32', point: [27.45, 56.74],
    buildings: [
      { id: 'main', name: 'Главный корпус', address: 'Корпус № 1' },
      { id: 'old-main', name: 'Старый главный корпус', address: 'Корпус № 2' },
    ],
  },
  { id: 'dudaev', name: 'Третий корпус', address: 'бул. Султана Дудаева, 17', point: [59.13, 50.76] },
  { id: 'ali', name: 'Четвёртый корпус', address: 'просп. Мохаммеда Али, 47', point: [76.52, 41.59] },
  { id: 'yashina', name: 'Учебный кампус', address: 'ул. Льва Яшина, 31А', point: [83.07, 58.21] },
];

const addresses = new Map([
  ['sheripova', /(?:^| )шерипова (?:д(?:ом)? )?32(?: |$)/u],
  ['dudaev', /(?:^| )дудаева (?:д(?:ом)? )?17(?:[аa](?:к\d+)?)?(?: |$)/u],
  ['ali', /(?:^| )(?:(?:м[оу]хам+ед[а-я]* али)|кирова) (?:д(?:ом)? )?47(?: |$)/u],
  ['yashina', /(?:^| )яшина (?:д(?:ом)? )?31 ?[аa](?: |$)/u],
]);

const numberedSites = new Map([
  ['1', 'main'], ['2', 'old-main'], ['3', 'dudaev'], ['4', 'ali'],
]);
const buildingNumbers = new Map([...numberedSites].map(([number, location]) => [location, number]));
const names = new Map([
  ['главный корпус', 'main'], ['новый главный корпус', 'main'], ['первый корпус', 'main'],
  ['старый главный корпус', 'old-main'], ['второй корпус', 'old-main'],
  ['третий корпус', 'dudaev'], ['четвертый корпус', 'ali'],
  ['кампус', 'yashina'], ['учебный кампус', 'yashina'], ['учебные корпуса кампуса', 'yashina'],
]);

const locations = new Map([[needsLocation.id, needsLocation]]);
const parentSites = new Map();
for (const site of campusSites) {
  locations.set(site.id, site);
  for (const building of site.buildings ?? []) {
    locations.set(building.id, building);
    parentSites.set(building.id, site.id);
  }
}

export function campusPoint(location) {
  return parentSites.get(location) ?? location;
}

export function campusLocationName(location) {
  return locations.get(location)?.name;
}

export function campusBuildingNumber(location) {
  return buildingNumbers.get(location);
}

function locationFromName(label) {
  const name = label.trim().replace(/\s+/gu, ' ').replace(/ чгу$/u, '');
  const number = /^(?:(?:учебный )?корпус (?:чгу )?)?0*([1-4])(?:-?(?:й|ый|ий))?(?: (?:учебный )?корпус)?$/u.exec(name)?.[1];
  return numberedSites.get(number) ?? names.get(name);
}

export function campusLocation(building) {
  const value = normalize((building ?? '').replaceAll('№', ' '));
  const place = value.replace(/[^\p{L}\d]+/gu, ' ').trim();
  const addressMatches = [...addresses].filter(([, pattern]) => pattern.test(place));
  const candidates = new Set(value.split(/[,;]/u).map(locationFromName).filter(Boolean));
  if (addressMatches.length > 1 || candidates.size > 1) return null;

  const address = addressMatches[0]?.[0];
  const named = candidates.values().next().value;
  if (address && named && campusPoint(named) !== address) return null;
  return named ?? address ?? null;
}

export function locateAppeal(appeal, place) {
  const inferred = place?.buildingFromText ? numberedSites.get(place.building) : null;
  return appeal.campusSite ?? inferred ?? needsLocation.id;
}

export function createCampusView(map, list, onSelect) {
  const controls = [];

  function addButton(parent, site, isMarker = false, isBuilding = false) {
    const button = document.createElement('button');
    const label = document.createElement('span');
    const title = document.createElement('strong');
    const count = document.createElement('span');
    button.type = 'button';
    button.className = isMarker ? 'map-marker' : 'campus-option';
    if (isBuilding) button.classList.add('campus-building');
    button.dataset.site = site.id;
    button.setAttribute('aria-pressed', 'false');
    title.textContent = site.name;
    label.className = isMarker ? 'marker-label' : 'campus-option-label';
    label.append(title);
    count.className = isMarker ? 'marker-count' : 'campus-count';
    count.setAttribute('aria-hidden', 'true');
    button.append(label, count);
    if (isMarker) {
      const [x, y] = site.point;
      button.style.setProperty('--pin-x', `${x}%`);
      button.style.setProperty('--pin-y', `${y}%`);
    } else if (site.address) {
      const description = document.createElement('small');
      description.textContent = site.address;
      label.append(description);
    }
    parent.append(button);
    button.addEventListener('click', () => onSelect(site.id));
    controls.push({ button, count, site, isMarker });
  }

  addButton(list, { id: allSites, name: 'Все обращения' });
  for (const site of campusSites) {
    addButton(map, site, true);
    addButton(list, site);
    for (const building of site.buildings ?? []) addButton(list, building, false, true);
  }
  addButton(list, needsLocation);

  const number = new Intl.NumberFormat('ru-RU');
  const plural = new Intl.PluralRules('ru-RU');
  const forms = { one: 'обращение', few: 'обращения', many: 'обращений', other: 'обращения' };

  return function renderCampusView(counts, selected) {
    for (const { button, count, site, isMarker } of controls) {
      const value = counts && (counts.get(site.id) ?? 0);
      count.textContent = counts ? number.format(value) : '—';
      button.setAttribute('aria-label', counts ? `${site.name}, ${number.format(value)} ${forms[plural.select(value)]}` : site.name);
      button.setAttribute('aria-pressed', String(site.id === selected));
      button.classList.toggle('has-count', value > 0);
      button.classList.toggle('contains-selection', isMarker && campusPoint(selected) === site.id);
      if (site.id === needsLocation.id) button.hidden = !value;
    }
  };
}
