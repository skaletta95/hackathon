import { redactPersonalData, redacted } from './redact.js';
import { campusSiteForAddress } from './campus.js';

export const columns = ['id', 'date', 'text', 'building', 'room'];

export class ImportError extends Error {}

export function decodeCsv(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new ImportError('Не удалось прочитать файл. Сохраните его в кодировке UTF-8.');
  }
}

// Positions refer to physical lines, including any line breaks inside a quoted field.
export function* readRecords(csv) {
  let fields = [];
  let value = '';
  let state = 'start';
  let line = 1;
  let startLine = 1;

  const malformed = () => new ImportError(
    `Файл не удалось разобрать. Проверьте разделители и кавычки в записи со строки ${startLine}.`,
  );

  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index];

    if (state === 'quoted') {
      if (character === '"') {
        if (csv[index + 1] === '"') {
          value += '"';
          index += 1;
        } else {
          state = 'closed';
        }
      } else {
        value += character;
        if (character === '\n') line += 1;
      }
      continue;
    }

    if (character === ',') {
      fields.push(value);
      value = '';
      state = 'start';
    } else if (character === '\n' || (character === '\r' && csv[index + 1] === '\n')) {
      if (character === '\r') index += 1;
      fields.push(value);
      yield { line: startLine, fields };
      line += 1;
      startLine = line;
      fields = [];
      value = '';
      state = 'start';
    } else if (state === 'closed' || character === '\r') {
      throw malformed();
    } else if (character === '"') {
      if (state !== 'start') throw malformed();
      state = 'quoted';
    } else {
      value += character;
      state = 'unquoted';
    }
  }

  if (state === 'quoted') throw malformed();
  if (state !== 'start' || fields.length > 0) {
    fields.push(value);
    yield { line: startLine, fields };
  }
}

const datePattern = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})(?:T(?<hour>\d{2}):(?<minute>\d{2})(?::(?<second>\d{2})(?:\.\d+)?)?(?:Z|[+-](?<offsetHour>\d{2}):(?<offsetMinute>\d{2})))?(?![\s\S])/u;

function isValidDate(value) {
  const parts = datePattern.exec(value)?.groups;
  if (!parts) return false;

  const { year, month, day, hour = 0, minute = 0, second = 0, offsetHour = 0, offsetMinute = 0 } = parts;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthLengths = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= monthLengths[month - 1]
    && hour <= 23 && minute <= 59 && second <= 59 && offsetHour <= 23 && offsetMinute <= 59;
}

function rejectionReason(fields, acceptedIds) {
  if (fields.length !== columns.length) return `Число полей — ${fields.length}. Ожидается 5.`;
  const [id, date, text] = fields;
  if (!id.trim()) return 'Отсутствует ID.';
  if (!date.trim()) return 'Отсутствует дата.';
  if (!text.trim()) return 'Пустой текст.';
  if (!isValidDate(date)) return 'Некорректная дата или время. Проверьте дату и укажите смещение для времени.';
  if (redactPersonalData(id) !== id) return 'ID похож на персональные данные. Укажите технический идентификатор.';
  if (acceptedIds.has(id)) return 'Повторный ID. Сохранена первая принятая запись.';
  return null;
}

function prepareLocation(value) {
  const location = redactPersonalData(value.trim());
  return location && location !== redacted ? location : null;
}

export function importAppeals(source) {
  const records = readRecords(source.replace(/^\uFEFF/u, ''));
  const header = records.next().value?.fields;
  if (header?.length !== columns.length || !columns.every((column, index) => column === header[index])) {
    throw new ImportError('Проверьте первую строку. Нужен заголовок id,date,text,building,room с запятыми.');
  }

  const acceptedIds = new Set();
  const appeals = [];
  const rejected = [];

  for (const { line, fields } of records) {
    const reason = rejectionReason(fields, acceptedIds);
    if (reason) {
      rejected.push({ line, reason });
      continue;
    }

    const [id, date, text, building, room] = fields;
    const campusSite = campusSiteForAddress(building);
    acceptedIds.add(id);
    appeals.push({
      id,
      date,
      text: redactPersonalData(text.trim()),
      building: prepareLocation(building),
      room: prepareLocation(room),
      ...(campusSite && { campusSite }),
    });
  }

  return { appeals, rejected };
}

export function analyzeAppeals(appeals) {
  return {
    processed: appeals.length,
    incompleteLocation: appeals.filter(({ building, room }) => !building || !room).length,
  };
}

function csvCell(value) {
  const text = String(value ?? '');
  // Neutralize cells a spreadsheet could interpret as formulas.
  const safe = /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function exportCsv(header, rows) {
  const records = rows.map((row) => row.map(csvCell).join(','));
  return `\uFEFF${[header.join(','), ...records].join('\r\n')}\r\n`;
}

export function exportAppeals(appeals) {
  return exportCsv(columns, appeals.map((appeal) => columns.map((column) => appeal[column])));
}
