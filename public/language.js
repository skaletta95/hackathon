import { symptoms, topicCues } from './symptoms.js';

export function normalize(text) {
  return text.normalize('NFKC').toLowerCase().replaceAll('ё', 'е').replaceAll(/[‐‑‒–—−]/gu, '-');
}

export const appealServices = new Map([
  ['ucomplex', 'UComplex'], ['network', 'Интернет и Wi-Fi'], ['library', 'Электронная библиотека'],
]);

export function appealDescription({ text, clarifications = [] }) {
  return [text, ...clarifications.map(({ answer }) => answer).filter(Boolean)].join('\n');
}

function normalizeServiceName(text) {
  return normalize(text).replace(/(?<![\p{L}\d])ю[ -]?комплекс(?:а|у|е|ом)?(?![\p{L}\d])/gu, 'ucomplex');
}

const stopWords = new Set('это все или еще где как что уже после перед только меня него очень если всем была было есть опять сегодня вчера одновременно'.split(' '));

function frequencies(text) {
  const counts = new Map();
  for (const word of normalize(text).match(/[а-яa-z]{3,}/gu) ?? []) {
    if (stopWords.has(word)) continue;
    const stem = word.replace(/(?:иями|ами|ыми|ими|ого|ему|ами|еть|ать|ить|ий|ый|ая|ое|ые|ом|ой|ам|ях|ов|ей|а|я|у|ю|ы|и|е)$/u, '');
    if (stem.length < 3) continue;
    counts.set(stem, 1);
    for (let index = 0; index + 3 <= stem.length; index += 1) {
      counts.set(`:${stem.slice(index, index + 3)}`, 0.25);
    }
  }
  return counts;
}

export function similarity(left, right) {
  let overlap = 0;
  for (const [feature, weight] of left.weights) overlap += weight * (right.weights.get(feature) ?? 0);
  return left.length && right.length ? overlap / (left.length * right.length) : 0;
}

// IDF is fitted to the symptom examples. Shared concepts and lexical similarity
// can support one another while frequent fragments contribute less.
const examples = symptoms.map(({ example }) => frequencies(example));
const documentFrequency = new Map();
for (const example of examples) {
  for (const feature of example.keys()) documentFrequency.set(feature, (documentFrequency.get(feature) ?? 0) + 1);
}

function vector(counts) {
  const weights = new Map();
  let squares = 0;
  for (const [feature, count] of counts) {
    const frequency = documentFrequency.get(feature) ?? 0;
    const weight = count * (1 + Math.log((examples.length + 1) / (frequency + 1)));
    weights.set(feature, weight);
    squares += weight * weight;
  }
  return { weights, length: Math.sqrt(squares) };
}

const model = symptoms.map((symptom, index) => ({ ...symptom, vector: vector(examples[index]) }));

function bestTopic(scores, text, building) {
  const hints = normalize(`${text} ${building ?? ''}`);
  const scoresByTopic = new Map();
  for (const { symptom, score } of scores) {
    scoresByTopic.set(symptom.category, Math.max(score, scoresByTopic.get(symptom.category) ?? 0));
  }
  for (const [topic, cue] of Object.entries(topicCues)) {
    if (cue.test(hints)) scoresByTopic.set(topic, 0.32 + (scoresByTopic.get(topic) ?? 0));
  }

  const [first, second] = [...scoresByTopic].sort((a, b) => b[1] - a[1]);
  if (!first || first[1] < 0.30) return { category: 'unknown', alternatives: [] };
  if (second && first[1] - second[1] < 0.11) {
    return { category: 'unknown', alternatives: [first[0], second[0]] };
  }
  return { category: first[0], alternatives: [] };
}

export function describeAppeal(appeal) {
  const description = appealDescription(appeal);
  const text = normalizeServiceName(description);
  const serviceName = appealServices.get(appeal.service);
  const serviceText = serviceName ? `${normalize(serviceName)} ${text}` : text;
  const features = vector(frequencies(text));
  const scores = model.map((symptom) => {
    const cueText = symptom.category === 'ucomplex' && appeal.service === 'ucomplex' ? serviceText : text;
    const matched = symptom.cues.filter((cue) => cue.test(cueText));
    const lexical = similarity(features, symptom.vector);
    return { symptom, matched, score: matched.length * 0.60 + lexical };
  });
  const topic = bestTopic(scores, serviceText, appeal.building);
  const [best, alternative] = scores.filter(({ symptom }) => symptom.category === topic.category)
    .sort((left, right) => right.score - left.score);
  const informationRequest = /^(?:подскажите|скажите|где можно|как получить)/u.test(text)
    && !/(?:не работа|не откры|ошиб|пропал|отказ|не получ|не уда|не могу (?:войти|зайти)|сломан|не гор)/u.test(text);
  const symptom = !informationRequest && best?.score >= 0.37 && (!alternative || best.score - alternative.score >= 0.10)
    ? best.symptom : null;

  const sentences = description.split(/(?<=[.!?])\s+|\r?\n/u).filter(Boolean);
  const excerpt = sentences.find((sentence) => best?.matched.some((cue) => cue.test(normalizeServiceName(sentence))))
    ?? sentences[0] ?? appeal.text;

  return {
    ...topic,
    explicitTopics: [...new Set([
      ...(serviceName ? [appeal.service] : []),
      ...scores.filter(({ symptom, matched }) => matched.length
        && topicCues[symptom.category]?.test(text)).map(({ symptom }) => symptom.category),
    ])],
    symptom: symptom ? { id: symptom.id, label: symptom.label, check: symptom.check } : null,
    excerpt: excerpt.length > 240 ? `${excerpt.slice(0, 237)}…` : excerpt,
    serviceNamed: /ucomplex/u.test(serviceText),
    otherServicesWork: /(?:другие|остальные) (?:сайты|сервисы|приложения)\s+(?:в порядке|(?:нормально )?(?:работают|открываются|доступны))|интернет (?:есть|работает)|через мобильн.{0,10}(?:данн|интернет)/u.test(text),
    features,
  };
}
