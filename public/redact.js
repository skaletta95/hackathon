export const redacted = '[скрыто]';

const name = '[А-ЯЁ][а-яё]+(?:-[А-ЯЁ]?[а-яё]+)?';
const surname = '[А-ЯЁ][а-яё]+(?:ов[ауы]?|ев[ауы]?|ёв[ауы]?|ин[ауы]?|ын[ауы]?|ский|ская|цкий|цкая|енко|ян|дзе|швили)';
const patronymic = '[А-ЯЁ][а-яё]+(?:ич(?:а|у|ем)?|овн[аеуы]|евн[аеуы]|ичн[аеуы]|иничн[аеуы])';
const initials = '[А-ЯЁ]\\. *[А-ЯЁ]\\.';
const betweenWords = (pattern) => new RegExp(`(?<![\\p{L}-])(?:${pattern})(?![\\p{L}-])`, 'gu');

const fullName = betweenWords(`${surname} +${name} +${patronymic}|${name} +${patronymic}(?: +${name})?`);
const nameWithInitials = betweenWords(`${name} +${initials}|${initials} *${name}`);
const nameWithSurname = betweenWords(`${name} +${surname}|${surname} +${name}`);
const labelledName = new RegExp(`(ФИО|Ф\. *И\. *О\.|меня зовут|мо[её] имя|с уважением[,]?)[: ]+(${name}(?: +${name}){0,2})`, 'giu');

const patterns = [
  /(?:https?:\/\/|www\.|(?:t\.me|telegram\.me|vk\.com|vk\.ru|ok\.ru|wa\.me)\/)[^\s<>()«»"']+/giu,
  /[\p{L}\p{N}._%+'-]+@(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}/gu,
  /(?<![\p{L}\p{N}])@[\p{L}\p{N}_]+/gu,
  /(?<![\p{L}\p{N}])(?:\+7|7|8)[ \t\u00A0().-]*\d{3}[ \t\u00A0().-]*\d{3}[ \t\u00A0.-]*\d{2}[ \t\u00A0.-]*\d{2}(?!\d)/gu,
  /(?<![\p{L}\p{N}])\+\d(?:[ \t\u00A0().-]*\d){9,14}(?!\d)/gu,
  /(?<!\d)\d{3}-\d{3}-\d{3}[ -]\d{2}(?!\d)/gu,
];

const privateAddress = /((?:домашний адрес|адрес проживания|проживаю по адресу)[ :]*)([^\r\n;!?]+)/giu;
const personalNumber = /((?:паспорт(?:а|ные данные)?|СНИЛС|ИНН|студенческий билет|студенческого билета|зач[её]тн(?:ая книжка|ой книжки)|номер личного дела|мой номер|телефон|тел\.)[ :]*[№#]?[ \t]*)(?:[\p{L}]{1,3}[- ]?)?\+?\(?\d[\d ()-]*\d/giu;

export function redactPersonalData(text) {
  let safe = text.replace(/\p{Cf}/gu, '');
  safe = safe.replace(privateAddress, `$1${redacted}`);
  for (const pattern of patterns) safe = safe.replace(pattern, redacted);
  return safe
    .replace(personalNumber, `$1${redacted}`)
    .replace(labelledName, `$1 ${redacted}`)
    .replace(fullName, redacted)
    .replace(nameWithInitials, redacted)
    .replace(nameWithSurname, redacted);
}
