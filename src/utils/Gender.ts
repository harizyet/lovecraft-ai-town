// Villagers are women and men. Gender is set when a villager is created; older saves, which have none,
// get it from the first name.

export type Gender = 'male' | 'female'

export const MALE_FIRST_NAMES = [
  'William', 'John', 'Richard', 'Robert', 'Henry', 'Thomas', 'Geoffrey', 'Walter', 'Hugh', 'Roger', 'Edmund', 'Gilbert',
  'Simon', 'Nicholas', 'Martin', 'Stephen', 'Peter', 'Adam', 'Matthew', 'Philip', 'Roland', 'Oswin', 'Edwin', 'Godfrey',
  'Harold', 'Arthur', 'Ernest', 'Silas', 'Josiah', 'Amos',
  // New England, early twentieth century
  'Albert', 'Alfred', 'Amasa', 'Asa', 'Augustus', 'Benjamin', 'Calvin', 'Carl', 'Cecil', 'Charles', 'Clarence', 'Clifford',
  'Cyrus', 'Daniel', 'Elbert', 'Eli', 'Elias', 'Elijah', 'Elmer', 'Ephraim', 'Everett', 'Ezra', 'Francis', 'Frank', 'Frederick',
  'George', 'Gideon', 'Herbert', 'Horace', 'Howard', 'Isaac', 'Jacob', 'James', 'Jedediah', 'Jeremiah', 'Jonas', 'Joseph',
  'Lemuel', 'Leonard', 'Lewis', 'Lucius', 'Luther', 'Nathaniel', 'Noah', 'Obadiah', 'Orville', 'Oscar', 'Otis', 'Percy',
  'Reuben', 'Rufus', 'Samuel', 'Seth', 'Solomon', 'Theodore', 'Titus', 'Tobias', 'Warren', 'Wilbur', 'Zachariah', 'Zebulon',
]

export const FEMALE_FIRST_NAMES = [
  'Alice', 'Matilda', 'Agnes', 'Margaret', 'Joan', 'Isabel', 'Eleanor', 'Edith', 'Emma', 'Beatrice', 'Cecily', 'Juliana',
  'Maud', 'Anne', 'Katherine', 'Elizabeth', 'Rose', 'Marion', 'Aveline', 'Constance', 'Mabel', 'Sybil', 'Adela', 'Emmeline',
  'Ethel', 'Florence', 'Hazel', 'Lillian', 'Harriet', 'Ruth',
  // New England, early twentieth century
  'Abigail', 'Adeline', 'Amelia', 'Augusta', 'Bertha', 'Bessie', 'Caroline', 'Charlotte', 'Clara', 'Cora', 'Dorcas', 'Dorothy',
  'Edna', 'Eliza', 'Elsie', 'Esther', 'Eunice', 'Evelyn', 'Frances', 'Gertrude', 'Grace', 'Hannah', 'Hepzibah', 'Hester', 'Ida',
  'Irene', 'Jane', 'Jemima', 'Josephine', 'Judith', 'Lavinia', 'Lena', 'Lois', 'Louisa', 'Lucy', 'Lydia', 'Marjorie', 'Martha',
  'Mary', 'Minnie', 'Miriam', 'Myrtle', 'Nancy', 'Nellie', 'Olive', 'Patience', 'Phoebe', 'Prudence', 'Rebecca', 'Sarah',
  'Susanna', 'Tabitha', 'Thankful', 'Violet', 'Winifred', 'Zillah',
]

export const LAST_NAMES = [
  // Occupational
  'Smith', 'Baker', 'Miller', 'Fletcher', 'Cooper', 'Carter', 'Fisher', 'Taylor', 'Weaver', 'Mason', 'Carpenter', 'Shepherd',
  'Cook', 'Brewer', 'Tanner', 'Hunter', 'Forester', 'Turner', 'Wright', 'Chandler', 'Thatcher', 'Sawyer', 'Hayward', 'Draper',
  'Cartwright', 'Wheeler', 'Potter', 'Glover', 'Farrier', 'Collier', 'Slater', 'Walker',
  // Geographic / settlement
  'Hill', 'Wood', 'Ford', 'Brook', 'Field', 'Marsh', 'Green', 'Stone', 'Vale', 'Meadow', 'Bridge', 'Well', 'Grove', 'Heath', 'Dale',
  'Atwood', 'Underhill', 'Westbrook', 'Eastwood', 'Northfield', 'Whitcomb', 'Pickering', 'Haverford', 'Aldridge', 'Merrimack',
  'Thornbury', 'Winslow', 'Hollis', 'Prescott', 'Danforth', 'Wentworth', 'Pemberton', 'Ashby', 'Kingsley', 'Fairbanks', 'Holbrook',
  // Descriptive
  'Strong', 'Long', 'Little', 'White', 'Black', 'Brown', 'Grey', 'Goodman', 'Hardy', 'Swift', 'Stern', 'Fair', 'Young', 'Elder',
  'Goodwin', 'Newcomb', 'Sweet', 'Wise', 'Bright', 'Gray',
  // Slightly more atmospheric
  'Ash', 'Thorn', 'Hawke', 'Flint', 'Oakley', 'Raven', 'Wolf', 'Fox', 'Crow', 'Hart', 'Rowan', 'Blackwood', 'Oakwood', 'Ashford',
  'Redbrook', 'Greenwood', 'Whateley', 'Armitage', 'Peaslee', 'Corey', 'Hutchins', 'Dunwich', 'Billington',
  'Starkweather', 'Wickersham', 'Thackeray', 'Blackmore', 'Cobb', 'Alden', 'Bradford', 'Standish', 'Brewster', 'Hobbs',
]

const FEMALE_SET = new Set(FEMALE_FIRST_NAMES.map((n) => n.toLowerCase()))
// first names used by outsiders (see OutsiderSystem) and anything else outside the lists
const EXTRA_FEMALE = new Set(['marian', 'seraphine'])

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
