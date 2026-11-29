import { CATEGORIES } from "/js/content.js";
import { ICON_FILES } from "/js/icons.js";
import { PICTURE_RATE_PERCENT } from "/js/level.js";

const body = document.querySelector("#qc-body");
const summary = document.querySelector("#qc-summary");
const esc = (value) => String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

const allWords = CATEGORIES.flatMap((category) => category.words.map((word) => ({ word, category })));
const mapped = allWords.filter(({ word }) => ICON_FILES[word]);
const duplicates = [];
const usage = new Map();
for (const { word } of mapped) {
  if (!usage.has(ICON_FILES[word])) usage.set(ICON_FILES[word], []);
  usage.get(ICON_FILES[word]).push(word);
}
for (const [file, words] of usage) if (words.length > 1) duplicates.push({ file, words });

const sameCategory = [];
for (const category of CATEGORIES) {
  const byIcon = new Map();
  for (const word of category.words) {
    const file = ICON_FILES[word];
    if (!file) continue;
    if (!byIcon.has(file)) byIcon.set(file, []);
    byIcon.get(file).push(word);
  }
  for (const [file, words] of byIcon) if (words.length > 1) sameCategory.push({ category, file, words });
}

summary.innerHTML = `
  <span><b>${mapped.length}</b> / ${allWords.length} words mapped</span>
  <span><b>${new Set(mapped.map(({ word }) => ICON_FILES[word])).size}</b> distinct icons</span>
  <span><b>${PICTURE_RATE_PERCENT}%</b> picture rate</span>
  <span><b>${duplicates.length}</b> icons reused across words</span>
  <span><b>${sameCategory.length}</b> same-category duplicate pairs</span>
`;

const rows = CATEGORIES.map((category) => {
  const words = category.words.map((word) => {
    const file = ICON_FILES[word];
    const hit = sameCategory.find((entry) => entry.category.id === category.id && entry.words.includes(word));
    return `
      <tr class="${hit ? "qc-dupe" : ""}">
        <td>${esc(category.title)}</td>
        <td>${esc(word)}</td>
        <td>${file ? `<img class="qc-icon" src="/icons/twemoji/${esc(file)}" alt="">` : '<span class="qc-muted">text</span>'}</td>
        <td>${file ? `<code>${esc(file)}</code>` : ""}</td>
        <td>${hit ? `<span class="qc-flag">duplicate in ${esc(category.title)}</span>` : ""}</td>
      </tr>`;
  });
  return words.join("");
}).join("");

body.innerHTML = `
  <table class="qc-table">
    <thead><tr><th>Category</th><th>Word</th><th>Icon</th><th>File</th><th>Flag</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
`;
