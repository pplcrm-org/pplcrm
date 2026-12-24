import { regionsForCountry, type Region } from './jurisdictions';

/**
 * The provinces, states and regions a workspace can restrict donors to. Canada and the United States
 * come from the jurisdictions module; the others are here because pplCRM models no elections there.
 *
 * Their codes carry the country ("DE-BY"), the Canadian and American ones do not ("ON").
 */
export const GERMAN_STATES: readonly Region[] = [
  { code: 'DE-BW', name: 'Baden-Württemberg' },
  { code: 'DE-BY', name: 'Bavaria' },
  { code: 'DE-BE', name: 'Berlin' },
  { code: 'DE-BB', name: 'Brandenburg' },
  { code: 'DE-HB', name: 'Bremen' },
  { code: 'DE-HH', name: 'Hamburg' },
  { code: 'DE-HE', name: 'Hesse' },
  { code: 'DE-MV', name: 'Mecklenburg-Vorpommern' },
  { code: 'DE-NI', name: 'Lower Saxony' },
  { code: 'DE-NW', name: 'North Rhine-Westphalia' },
  { code: 'DE-RP', name: 'Rhineland-Palatinate' },
  { code: 'DE-SL', name: 'Saarland' },
  { code: 'DE-SN', name: 'Saxony' },
  { code: 'DE-ST', name: 'Saxony-Anhalt' },
  { code: 'DE-SH', name: 'Schleswig-Holstein' },
  { code: 'DE-TH', name: 'Thuringia' },
];

export const FRENCH_REGIONS: readonly Region[] = [
  { code: 'FR-ARA', name: 'Auvergne-Rhône-Alpes' },
  { code: 'FR-BFC', name: 'Bourgogne-Franche-Comté' },
  { code: 'FR-BRE', name: 'Brittany' },
  { code: 'FR-CVL', name: 'Centre-Val de Loire' },
  { code: 'FR-COR', name: 'Corsica' },
  { code: 'FR-GES', name: 'Grand Est' },
  { code: 'FR-HDF', name: 'Hauts-de-France' },
  { code: 'FR-IDF', name: 'Île-de-France' },
  { code: 'FR-NOR', name: 'Normandy' },
  { code: 'FR-NAQ', name: 'Nouvelle-Aquitaine' },
  { code: 'FR-OCC', name: 'Occitania' },
  { code: 'FR-PDL', name: 'Pays de la Loire' },
  { code: 'FR-PAC', name: "Provence-Alpes-Côte d'Azur" },
];

export const INDIAN_STATES: readonly Region[] = [
  { code: 'IN-AP', name: 'Andhra Pradesh' },
  { code: 'IN-AR', name: 'Arunachal Pradesh' },
  { code: 'IN-AS', name: 'Assam' },
  { code: 'IN-BR', name: 'Bihar' },
  { code: 'IN-CG', name: 'Chhattisgarh' },
  { code: 'IN-GA', name: 'Goa' },
  { code: 'IN-GJ', name: 'Gujarat' },
  { code: 'IN-HR', name: 'Haryana' },
  { code: 'IN-HP', name: 'Himachal Pradesh' },
  { code: 'IN-JH', name: 'Jharkhand' },
  { code: 'IN-KA', name: 'Karnataka' },
  { code: 'IN-KL', name: 'Kerala' },
  { code: 'IN-MP', name: 'Madhya Pradesh' },
  { code: 'IN-MH', name: 'Maharashtra' },
  { code: 'IN-MN', name: 'Manipur' },
  { code: 'IN-ML', name: 'Meghalaya' },
  { code: 'IN-MZ', name: 'Mizoram' },
  { code: 'IN-NL', name: 'Nagaland' },
  { code: 'IN-OD', name: 'Odisha' },
  { code: 'IN-PB', name: 'Punjab' },
  { code: 'IN-RJ', name: 'Rajasthan' },
  { code: 'IN-SK', name: 'Sikkim' },
  { code: 'IN-TN', name: 'Tamil Nadu' },
  { code: 'IN-TG', name: 'Telangana' },
  { code: 'IN-TR', name: 'Tripura' },
  { code: 'IN-UP', name: 'Uttar Pradesh' },
  { code: 'IN-UT', name: 'Uttarakhand' },
  { code: 'IN-WB', name: 'West Bengal' },
  { code: 'IN-DL', name: 'Delhi (UT)' },
  { code: 'IN-JK', name: 'Jammu and Kashmir (UT)' },
  { code: 'IN-LA', name: 'Ladakh (UT)' },
  { code: 'IN-PY', name: 'Puducherry (UT)' },
];

function donorRegionsForCountry(country: string): readonly Region[] {
  if (country === 'DE') return GERMAN_STATES;
  if (country === 'FR') return FRENCH_REGIONS;
  if (country === 'IN') return INDIAN_STATES;
  return regionsForCountry(country);
}

/** A region name without what people leave out or write differently: case, accents, hyphens and "(UT)". */
function comparableName(name: string): string {
  return name
    .replace(/\(.*\)/, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

/**
 * What a donor wrote as their province or state, as a code: "Ontario" in Canada becomes "ON". Names are
 * read only within the donor's country (a two-letter code). Anything else comes back upper-cased.
 */
export function donorRegionCode(country: string, written: string): string {
  const name = comparableName(written);
  const region = name ? donorRegionsForCountry(country).find((r) => comparableName(r.name) === name) : undefined;
  return region?.code ?? written.trim().toUpperCase();
}
