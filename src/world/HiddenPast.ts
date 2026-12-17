import { BuildingType } from '@/types'

// What happened here before the game began. Each village is given one of these: something done long ago by
// the forebears of a family still living in it, a few physical traces left in particular places, and a few
// people who half remember. Nobody is told the whole of it. It is printed only when the village ends.
// `{family}` is replaced by the surname of a living villager.

export interface ClueSpec {
  key: string
  places: BuildingType[] // first standing building of these, in order of preference
  find: string // what a person would see, with no explanation
  minStage: number
}

export interface PastSpec {
  id: string
  title: string
  truth: string
  clues: ClueSpec[]
  memories: string[]
}

export const PASTS: PastSpec[] = [
  {
    id: 'winter_tally',
    title: 'The Winter of the Short Count',
    truth: 'In the hard winter of 1816, when no grain would come up the road, the {family} forebear and four others went at night to a hollow under the north field and made a bargain they did not understand. The stores never emptied that winter. In exchange one name was struck from the parish book each year afterward and left for whatever had fed them, and the village taught itself not to count its own people. The last name was struck in 1871, and the debt has stood unpaid since.',
    clues: [
      { key: 'register', places: [BuildingType.CHURCH], find: 'a parish register in which one line has been scraped from the page in every year from 1817 to 1871', minStage: 1 },
      { key: 'ledger', places: [BuildingType.SHOP, BuildingType.RESTAURANT], find: 'an old store ledger showing the same quantity of flour drawn every week of the winter of 1816, and none ever delivered', minStage: 1 },
      { key: 'chairs', places: [BuildingType.MANOR, BuildingType.HOME], find: 'a locked cupboard holding fifty-five small wooden pegs, each burned with a set of initials', minStage: 2 },
      { key: 'beam', places: [BuildingType.TAVERN, BuildingType.WORKSHOP], find: 'tally marks cut into the underside of a beam, in fives, stopping partway through a five', minStage: 3 },
      { key: 'letter', places: [BuildingType.GUARDHOUSE, BuildingType.APOTHECARY], find: 'an unsent letter of 1871 reading "I will not choose this year, and may God forgive whoever it chooses for itself"', minStage: 3 },
    ],
    memories: [
      'Your grandmother would never let anyone count heads at table, and slapped you once for doing it.',
      'As a child you heard old people say a name aloud and then agree that there had never been such a person.',
      'There is a rhyme about setting out five and coming home four that nobody will finish.',
    ],
  },
  {
    id: 'drowned_bell',
    title: 'The Bell That Was Put Under',
    truth: 'In 1794 the first meeting-house bell was cast by a {family} with metal taken from a ring of standing stones up the valley. When it rang, something far underground answered it, a little nearer each time. The congregation sank the bell in deep water by night, hung a wooden clapper in the new one, and swore their children never to let the old one be raised. It is still down there, and the thing that answered has not stopped listening.',
    clues: [
      { key: 'clapper', places: [BuildingType.CHURCH], find: 'the church bell fitted with a clapper of wood bound in wool, deliberately muffled', minStage: 1 },
      { key: 'bill', places: [BuildingType.SHOP, BuildingType.WORKSHOP], find: 'a founder\'s bill of 1794 for casting one bell, the metal entered as "gathered from the old stones"', minStage: 1 },
      { key: 'rope', places: [BuildingType.PIER, BuildingType.TAVERN], find: 'a great coil of rotted rope and three block pulleys stored long ago and never claimed', minStage: 2 },
      { key: 'sampler', places: [BuildingType.HOME, BuildingType.MANOR], find: 'a child\'s sampler stitched "Let it lie, let it lie, and ring no answer"', minStage: 2 },
      { key: 'soundings', places: [BuildingType.APOTHECARY, BuildingType.GUARDHOUSE, BuildingType.MANOR], find: 'a notebook recording knocks heard under the floor after each ringing, the intervals growing shorter', minStage: 3 },
    ],
    memories: [
      'You were whipped as a child for striking an iron pot so that it rang, and were never told why.',
      'Your father would stop with his spoon raised when a certain low note sounded, and wait, and only then eat.',
      'An old relation said that whoever fishes something heavy out of deep water should cut the line.',
    ],
  },
  {
    id: 'the_lodger',
    title: 'The Guest of the North Room',
    truth: 'In 1858 the {family} house took in a lodger who paid in coin older than the country and asked only for a room with no looking-glass. In seven years the lodger did not age. Those who spent evenings there came away with another person\'s memories and lost their own, and when the household at last bricked up the room there were two of the daughter, one on each side of the wall. The family has never been certain which of them they kept.',
    clues: [
      { key: 'coins', places: [BuildingType.SHOP, BuildingType.RESTAURANT], find: 'a drawer of worn coins stamped with no king or country anyone can name', minStage: 1 },
      { key: 'portrait', places: [BuildingType.MANOR, BuildingType.HOME], find: 'a family likeness of 1859 in which a second, identical daughter has been carefully painted out', minStage: 1 },
      { key: 'glass', places: [BuildingType.TAVERN, BuildingType.APOTHECARY], find: 'a crate of looking-glasses, every one turned to the wall and pasted over with newspaper of 1865', minStage: 2 },
      { key: 'mortar', places: [BuildingType.HOME, BuildingType.WORKSHOP], find: 'a mason\'s note for bricking up a doorway, with the line "she is to be fed through the gap until Friday"', minStage: 3 },
      { key: 'diary', places: [BuildingType.GUARDHOUSE, BuildingType.CHURCH], find: 'a diary whose handwriting changes in the middle of a sentence and never changes back', minStage: 3 },
    ],
    memories: [
      'There was a wall at home you were told never to knock on, because it was rude.',
      'Your mother sometimes asked you small questions from your own childhood, and watched closely while you answered.',
      'You were once told that a polite guest is one who leaves you as many people as they found.',
    ],
  },
]

// Small things, seen by one person alone, which might be nothing. {name} is the witness.
export const SIGNS: string[] = [
  'saw a lit window in a room that has no window',
  'heard their own name called from the well, in their own voice',
  'found their footprints in the morning mud going out, and none coming back',
  'counted the houses on the road and got one more than there are',
  'saw the dogs all sit and face the same empty field',
  'woke with soil under their nails and the door still barred',
  'heard someone breathing patiently behind the plaster',
  'saw a neighbour standing quite still in the dark, who swears to having been in bed',
  'found the clocks in the house agreeing on an hour that had not yet come',
  'smelled the sea, very strongly, in a shut upstairs room',
]
