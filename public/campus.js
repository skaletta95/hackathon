export const allSites = 'all';
export const outsideMap = 'outside';

export const campusSites = [
  { id: 'sheripova', name: 'Шерипова, 32', address: 'Главный корпус и корпус № 2', point: [27.45, 56.74] },
  { id: 'dudaev', name: 'Дудаева, 17', address: 'Учебный корпус № 3', point: [59.13, 50.76] },
  { id: 'ali', name: 'Мохаммеда Али, 47', address: 'Учебный корпус № 4', point: [76.52, 41.59] },
  { id: 'yashina', name: 'Льва Яшина, 31А', address: 'Учебные корпуса кампуса', point: [83.07, 58.21] },
];

const addresses = new Map([
  ['sheripova', /(?:^| )(?:главный корпус(?: чгу)?$|шерипова (?:д(?:ом)? )?32(?: |$))/u],
  ['dudaev', /(?:^| )дудаева (?:д(?:ом)? )?17(?:[аa](?:к\d+)?)?(?: |$)/u],
  ['ali', /(?:^| )(?:(?:м[оу]хам+ед[а-я]* али)|кирова) (?:д(?:ом)? )?47(?: |$)/u],
  ['yashina', /(?:^| )яшина (?:д(?:ом)? )?31 ?[аa](?: |$)/u],
]);

const demoSites = new Map([
  ['1', 'sheripova'], ['2', 'sheripova'], ['3', 'dudaev'], ['4', 'ali'],
]);

export function campusSiteForAddress(building) {
  const place = (building ?? '').toLowerCase().replace(/ё/gu, 'е').replace(/[^\p{L}\d]+/gu, ' ').trim();
  const matches = [...addresses].filter(([, pattern]) => pattern.test(place));
  return matches.length === 1 ? matches[0][0] : null;
}

export function locateAppeal(campusSite, analyzedBuilding, isDemo) {
  return campusSite ?? (isDemo ? demoSites.get(analyzedBuilding) : null) ?? outsideMap;
}

export function createCampusView(map, list, onSelect) {
  const controls = [];

  function addButton(parent, site, isMarker = false) {
    const button = document.createElement('button');
    const label = document.createElement('span');
    const title = document.createElement('strong');
    const count = document.createElement('span');
    button.type = 'button';
    button.className = isMarker ? 'map-marker' : 'campus-option';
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
    controls.push({ button, count, site });
  }

  addButton(list, { id: allSites, name: 'Все обращения' });
  for (const site of campusSites) {
    addButton(map, site, true);
    addButton(list, site);
  }
  addButton(list, { id: outsideMap, name: 'Вне карты' });

  const number = new Intl.NumberFormat('ru-RU');
  const plural = new Intl.PluralRules('ru-RU');
  const forms = { one: 'обращение', few: 'обращения', many: 'обращений', other: 'обращения' };

  return function renderCampusView(counts, selected) {
    for (const { button, count, site } of controls) {
      const value = counts && (counts.get(site.id) ?? 0);
      count.textContent = counts ? number.format(value) : '—';
      button.setAttribute('aria-label', counts ? `${site.name}, ${number.format(value)} ${forms[plural.select(value)]}` : site.name);
      button.setAttribute('aria-pressed', String(site.id === selected));
      button.classList.toggle('has-count', value > 0);
    }
  };
}
