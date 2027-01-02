/**
 * One spelling for the parts of an address, used for the official files when they are loaded and for a
 * household when it is looked up. After a change here, load the files again: the stored rows keep the
 * old spelling.
 */

const TYPES: Record<string, readonly string[]> = {
  ALLEY: ['ALLEY', 'ALY'],
  AVE: ['AVENUE', 'AVE', 'AV'],
  BLVD: ['BOULEVARD', 'BLVD', 'BOUL'],
  CIR: ['CIRCLE', 'CIR', 'CRCL'],
  CIRCT: ['CIRCUIT', 'CIRCT', 'CRCT'],
  CONC: ['CONCESSION', 'CONC', 'CON'],
  CRES: ['CRESCENT', 'CRES', 'CRESC', 'CR'],
  CRT: ['COURT', 'CRT', 'CT'],
  CTY: ['COUNTY', 'CTY', 'CO'],
  CV: ['COVE', 'CV'],
  DR: ['DRIVE', 'DR'],
  DRWY: ['DRIVEWAY', 'DRWY', 'DRVWAY'],
  ESPL: ['ESPLANADE', 'ESPL'],
  EXPY: ['EXPRESSWAY', 'EXPY'],
  GDNS: ['GARDENS', 'GDNS', 'GARDEN'],
  GRV: ['GROVE', 'GRV', 'GROV'],
  HTS: ['HEIGHTS', 'HTS'],
  HWY: ['HIGHWAY', 'HWY'],
  LANE: ['LANE', 'LN'],
  LANEWY: ['LANEWAY', 'LANEWY'],
  LNDG: ['LANDING', 'LNDG', 'LANDNG'],
  PK: ['PARK', 'PK'],
  PKY: ['PARKWAY', 'PKY', 'PKWY'],
  PL: ['PLACE', 'PL'],
  PROM: ['PROMENADE', 'PROM'],
  PT: ['POINT', 'PT'],
  PVT: ['PRIVATE', 'PVT'],
  RD: ['ROAD', 'RD'],
  RDGE: ['RIDGE', 'RDGE'],
  REG: ['REGIONAL', 'REG'],
  RTE: ['ROUTE', 'RTE'],
  SDRD: ['SIDEROAD', 'SDRD', 'SIDERD', 'SRD'],
  SQ: ['SQUARE', 'SQ'],
  ST: ['STREET', 'ST', 'STR'],
  TERR: ['TERRACE', 'TERR', 'TER'],
  TLINE: ['TOWNLINE', 'TLINE'],
  TRL: ['TRAIL', 'TRL', 'TR'],
  WAY: ['WAY', 'WY'],
  // Directions
  N: ['NORTH', 'N'],
  S: ['SOUTH', 'S'],
  E: ['EAST', 'E'],
  W: ['WEST', 'W'],
};

const ORDINALS =
  'FIRST SECOND THIRD FOURTH FIFTH SIXTH SEVENTH EIGHTH NINTH TENTH ELEVENTH TWELFTH THIRTEENTH FOURTEENTH FIFTEENTH SIXTEENTH SEVENTEENTH EIGHTEENTH NINETEENTH TWENTIETH'.split(
    ' ',
  );
const ORDINAL_ENDINGS = ['TH', 'ST', 'ND', 'RD'];

const SPELLINGS = new Map<string, string>([
  ...Object.entries(TYPES).flatMap(([key, words]) => words.map((word): [string, string] => [word, key])),
  ...ORDINALS.map((word, index): [string, string] => [word, `${index + 1}${ORDINAL_ENDINGS[index + 1] ?? 'TH'}`]),
]);

/** A unit written behind the street: "Main St Unit 4", "Main St #4", "Main St, Apt 4". */
const UNIT = /[\s,]+(?:#\s*\w+|(?:UNIT|APT|APARTMENT|SUITE|STE)\.?\s+#?(?:[A-Z]|\w*\d\w*)|BSMT)\s*$/;

/** Capitals without accents; apostrophes and points vanish, other signs become spaces. */
function words(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f'’.]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** "Saint Clair Ave. West", "St. Clair Avenue W" and "ST CLAIR AVE W" are one street. */
export function streetKey(street: string): string {
  const withoutUnit = street.normalize('NFKD').toUpperCase().replace(UNIT, '');
  return words(withoutUnit)
    .map((word, index, all) => {
      // At the front "St" is a saint, unless nothing follows it.
      if (index === 0 && all.length > 1 && (word === 'ST' || word === 'SAINT' || word === 'STE')) return 'SAINT';
      return SPELLINGS.get(word) ?? word;
    })
    .join(' ')
    .replace(/\bSIDE RD\b/g, 'SDRD')
    .replace(/\bTOWN LINE\b/g, 'TLINE');
}

/** "120 a" and "120A" are one number. Null for anything else, such as a range or "12 1/2". */
export function numberKey(number: string): string | null {
  const match = /^0*(\d+)\s*([A-Z]?)$/.exec(number.trim().toUpperCase());
  return match ? `${match[1]}${match[2]}` : null;
}

/** "18 Eddington Place" as number and street, or null when it does not start with a number. */
export function splitAddress(address: string): { number: string; street: string } | null {
  const match = /^\s*(\d+[A-Za-z]?)\s+(\S.*)$/.exec(address);
  return match?.[1] && match[2] ? { number: match[1], street: match[2] } : null;
}

const MUNICIPAL_WORDS =
  /^(?:(?:FORMER|THE|CITY|TOWN|TOWNSHIP|VILLAGE|MUNICIPALITY|COUNTY|REGION|REGIONAL|DISTRICT|CORPORATION|OF) )+|(?: (?:TOWNSHIP|TWP))+$/g;

/** "City of St. Catharines" and "Saint Catharines" are one place. */
export function placeKey(place: string): string {
  return words(place).join(' ').replace(MUNICIPAL_WORDS, '').replace(/^ST /, 'SAINT ');
}

/** The names in one field. Merged municipalities are often written with a slash: "Dutton/Dunwich". */
export function placeKeys(place: string): string[] {
  const names = [place, ...(place.includes('/') ? place.split('/') : [])];
  return names.map(placeKey).filter((key) => key.length > 1);
}

/** A whole Canadian postal code as "K1A0A1", or null. */
export function postalKey(postalCode: string): string | null {
  const key = postalCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return /^[A-Z]\d[A-Z]\d[A-Z]\d$/.test(key) ? key : null;
}
