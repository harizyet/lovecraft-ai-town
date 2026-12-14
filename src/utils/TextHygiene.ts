// Some local models slip into Chinese mid-sentence ("a ragged意义的 circle"). The village is written in English,
// so replies are cleaned of East Asian script before anything reads them.

const FOREIGN = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]'
const RUNS = new RegExp(` *${FOREIGN}+(?: *${FOREIGN}+)* *`, 'gu')

// their punctuation, which tends to come with them; quotes become apostrophes so that JSON stays whole
const PUNCTUATION: Record<string, string> = {
  '，': ', ', '。': '. ', '、': ', ', '；': '; ', '：': ': ', '！': '! ', '？': '? ', '（': ' (', '）': ') ', '「': "'", '」': "'", '『': "'", '』': "'", '《': "'", '》': "'",
}
const MARKS = new RegExp(`[${Object.keys(PUNCTUATION).join('')}] ?`, 'g')

export function englishOnly(text: string): string {
  return text
    .replace(MARKS, (m) => PUNCTUATION[m[0]])
    .replace(RUNS, (match: string, at: number, whole: string) => {
      // leave one space where the run stood between two words, none against punctuation or an edge
      const before = whole[at - 1]
      const after = whole[at + match.length]
      return before && after && !/[\s"'([]/.test(before) && !/[\s.,;:!?"')\]]/.test(after) ? ' ' : ''
    })
}
