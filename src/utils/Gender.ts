// Villagers are women and men. Gender is set when a villager is created; older saves, which have none,
// get it from the first name.

export type Gender = 'male' | 'female'

export const MALE_FIRST_NAMES = [
  'William', 'John', 'Richard', 'Robert', 'Henry', 'Thomas', 'Geoffrey', 'Walter', 'Hugh', 'Roger', 'Edmund', 'Gilbert',
  'Simon', 'Nicholas', 'Martin', 'Stephen', 'Peter', 'Adam', 'Matthew', 'Philip', 'Roland', 'Oswin', 'Edwin', 'Godfrey',
  'Harold', 'Arthur', 'Ernest', 'Silas', 'Josiah', 'Amos',
]

export const FEMALE_FIRST_NAMES = [
  'Alice', 'Matilda', 'Agnes', 'Margaret', 'Joan', 'Isabel', 'Eleanor', 'Edith', 'Emma', 'Beatrice', 'Cecily', 'Juliana',
  'Maud', 'Anne', 'Katherine', 'Elizabeth', 'Rose', 'Marion', 'Aveline', 'Constance', 'Mabel', 'Sybil', 'Adela', 'Emmeline',
  'Ethel', 'Florence', 'Hazel', 'Lillian', 'Harriet', 'Ruth',
]

const FEMALE_SET = new Set(FEMALE_FIRST_NAMES.map((n) => n.toLowerCase()))
// first names used by outsiders (see OutsiderSystem) and anything else outside the lists
const EXTRA_FEMALE = new Set(['marian', 'seraphine', 'evelyn', 'miriam'])

export function inferGender(name: string): Gender {
  const first = name.replace(/^(?:Inspector|Examiner)\s+/i, '').split(/\s+/)[0]?.toLowerCase() ?? ''
  return FEMALE_SET.has(first) || EXTRA_FEMALE.has(first) ? 'female' : 'male'
}

export function genderOf(a: { name: string; gender?: Gender }): Gender {
  return a.gender ?? inferGender(a.name)
}

export interface Pronouns {
  subject: string
  object: string
  possessive: string
  reflexive: string
  noun: string // "woman" or "man"
}

export function pronounsOf(a: { name: string; gender?: Gender }): Pronouns {
  return genderOf(a) === 'female'
    ? { subject: 'she', object: 'her', possessive: 'her', reflexive: 'herself', noun: 'woman' }
    : { subject: 'he', object: 'him', possessive: 'his', reflexive: 'himself', noun: 'man' }
}
