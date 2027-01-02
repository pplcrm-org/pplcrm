import type { AddressDataSlug } from '@common';

/**
 * Where each official address file is, and how to read it. `address-data-cli.ts` loads them.
 *
 * To add one: read the licence of the publisher, add the credit to `ADDRESS_DATA_CREDITS` in
 * `libs/common` (the file's slug comes from there), then the entry here. Only a licence that allows
 * copying, adapting and commercial use will do. Files left out on 2027-01-02:
 *  - Niagara Region and Windsor: the licence page could not be read.
 *  - Haldimand and West Parry Sound: the licence fits, the server did not answer.
 */
export interface AddressFields {
  /** The number and the street in one field, or in `number` and `street`. */
  address?: string;
  number?: string;
  /** Written after the number, such as the A of 120A. */
  numberSuffix?: string;
  /** Joined with spaces, so the type and the direction can be fields of their own. */
  street?: readonly string[];
  /** The names a resident may write as the town. */
  places?: readonly string[];
  postalCode?: string;
}

interface AddressSourceBase {
  slug: AddressDataSlug;
  country: 'CA';
  region: 'ON';
  /** Names that stand for the whole area. Only for one municipality: in a county each row names its own. */
  places: readonly string[];
  approximate: boolean;
  fields: AddressFields;
  /** A load with fewer usable addresses fails and keeps the old ones: the file has changed or is cut off. */
  minimum: number;
}

export type AddressSource = AddressSourceBase &
  (
    | {
        kind: 'arcgis';
        /** The layer, without `/query`. */
        url: string;
        where?: string;
      }
    | {
        kind: 'csv';
        /** The package in a CKAN catalogue, and the name of the file in it. */
        packageUrl: string;
        fileName: string;
        /** Rows count only when this field has this value. */
        only?: { field: string; value: string };
        /** The field with the position as GeoJSON. */
        geometry: string;
      }
    | {
        kind: 'folder';
        /** The CSV files of the unpacked download. */
        filePattern: RegExp;
        /** Pairs of latitude and longitude, best first. */
        positions: readonly (readonly [lat: string, lng: string])[];
      }
  );

const ONTARIO = { country: 'CA', region: 'ON', approximate: false } as const;

export const ADDRESS_SOURCES: readonly AddressSource[] = [
  {
    ...ONTARIO,
    slug: 'toronto',
    places: ['Toronto'],
    kind: 'csv',
    packageUrl:
      'https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/package_show?id=address-points-municipal-toronto-one-address-repository',
    fileName: 'Address Points - 4326.csv',
    only: { field: 'MAINT_STAGE', value: 'REGULAR' },
    geometry: 'geometry',
    // The former municipality: some street names exist in several of them.
    fields: { address: 'ADDRESS_FULL', places: ['MUNICIPALITY_NAME'] },
    minimum: 450_000,
  },
  {
    ...ONTARIO,
    slug: 'york',
    places: [],
    kind: 'arcgis',
    url: 'https://ww3.yorkmaps.ca/arcgis/rest/services/Geocortex/OpenData/MapServer/6',
    fields: {
      address: 'FULL_CIVIC_ADDR',
      places: ['MUNICIPALITY', 'MAIL_COMMUNITY_NAME'],
      postalCode: 'MAIL_POSTAL_CODE',
    },
    minimum: 350_000,
  },
  {
    ...ONTARIO,
    slug: 'ottawa',
    places:
      'Ottawa,Ashton,Barrhaven,Carlsbad Springs,Carp,Constance Bay,Cumberland,Dunrobin,Edwards,Fitzroy Harbour,Gloucester,Greely,Kanata,Kars,Kenmore,Kinburn,Manotick,Metcalfe,Munster,Navan,Nepean,North Gower,Orleans,Osgoode,Richmond,Rockcliffe,Sarsfield,Stittsville,Vanier,Vars,Woodlawn'.split(
        ',',
      ),
    kind: 'arcgis',
    url: 'https://maps.ottawa.ca/arcgis/rest/services/Municipal_Address/MapServer/0',
    fields: { address: 'FULLADDR' },
    minimum: 300_000,
  },
  {
    ...ONTARIO,
    slug: 'hamilton',
    places: ['Hamilton'],
    kind: 'arcgis',
    url: 'https://services.arcgis.com/rYz782eMbySr2srL/arcgis/rest/services/Addresses/FeatureServer/1',
    fields: {
      number: 'NUMBER_COMPLETE',
      street: ['FULL_STREET_NAME'],
      places: ['COMMUNITY'],
      postalCode: 'POSTAL_CODE',
    },
    minimum: 150_000,
  },
  {
    ...ONTARIO,
    slug: 'waterloo-region',
    places: [],
    kind: 'arcgis',
    url: 'https://utility.arcgis.com/usrsvcs/servers/d4d0c6dedec14e59930688f3830776c6/rest/services/OpenData/OpenData/MapServer/1',
    where: "AddressPointType NOT IN ('Theoretical', 'Utility')",
    fields: { address: 'FullAddress', places: ['Municipality', 'Settlement'] },
    minimum: 120_000,
  },
  {
    ...ONTARIO,
    slug: 'kingston',
    places: ['Kingston'],
    kind: 'arcgis',
    url: 'https://utility.arcgis.com/usrsvcs/servers/d76e1fe447e84cb1983c76e1cb9dadb4/rest/services/Planning/Civic_Address_Point_Public/FeatureServer/0',
    fields: {
      number: 'ADDRESS_NUMBER',
      numberSuffix: 'ADDRESS_NUMBER_SUFFIX',
      street: ['STREET'],
      postalCode: 'POSTAL_CODE',
    },
    minimum: 30_000,
  },
  {
    ...ONTARIO,
    slug: 'oakville',
    places: ['Oakville'],
    kind: 'arcgis',
    url: 'https://maps.oakville.ca/oakgis/rest/services/ArcGISOnline/AGO_Oakville_Misc_Layers/MapServer/15',
    fields: { address: 'ADDRESS' },
    minimum: 50_000,
  },
  {
    ...ONTARIO,
    slug: 'greater-sudbury',
    places: ['Sudbury', 'Greater Sudbury'],
    kind: 'arcgis',
    url: 'https://services.arcgis.com/q3mIlR87lZlZsds3/arcgis/rest/services/Address_and_Building_Roofline/FeatureServer/2',
    where: "ADDRESSLIFECYCLESTATUS = 'Active'",
    fields: { address: 'FULLADDRESSTEXT', places: ['COMMUNITY'] },
    minimum: 45_000,
  },
  {
    ...ONTARIO,
    slug: 'barrie',
    places: ['Barrie'],
    kind: 'arcgis',
    url: 'https://gispublic.barrie.ca/arcgis/rest/services/Open_Data/AddressVW/MapServer/0',
    where: "STATUS = 'Current'",
    fields: { address: 'FULLADDR' },
    minimum: 40_000,
  },
  {
    ...ONTARIO,
    slug: 'guelph',
    places: [],
    kind: 'arcgis',
    url: 'https://gismaps.guelph.ca/hosting/rest/services/OpenData/OpenData1/FeatureServer/0',
    fields: { address: 'ADDRESS', places: ['PLACE'], postalCode: 'POSTCODE' },
    minimum: 35_000,
  },
  {
    ...ONTARIO,
    slug: 'thunder-bay',
    places: [],
    kind: 'arcgis',
    url: 'https://services5.arcgis.com/h9xShea49ZANgOtx/arcgis/rest/services/Municipal_Address_Feature_Layer/FeatureServer/0',
    fields: { address: 'COMPLETE', places: ['CITY'] },
    minimum: 30_000,
  },
  {
    ...ONTARIO,
    slug: 'huron',
    places: [],
    kind: 'arcgis',
    url: 'https://services1.arcgis.com/Nl1VlZHemqspPW1n/arcgis/rest/services/Municipal_911_Address/FeatureServer/0',
    fields: { address: 'FullAddress', places: ['Mun'] },
    minimum: 25_000,
  },
  {
    ...ONTARIO,
    slug: 'dufferin',
    places: [],
    kind: 'arcgis',
    url: 'https://services5.arcgis.com/C0BEdgagVaXzcw0W/arcgis/rest/services/Address_Points_DufferinCounty_Open_Data/FeatureServer/0',
    fields: { address: 'FULLADDY', places: ['TOWN'] },
    minimum: 20_000,
  },
  {
    ...ONTARIO,
    slug: 'cornwall',
    places: ['Cornwall'],
    kind: 'arcgis',
    url: 'https://services2.arcgis.com/tPtW2sjE3XOR63A7/arcgis/rest/services/AddressPoints/FeatureServer/34',
    fields: { address: 'ADDRESS', postalCode: 'POSTAL' },
    minimum: 14_000,
  },
  {
    ...ONTARIO,
    slug: 'quinte-west',
    places: ['Quinte West'],
    kind: 'arcgis',
    url: 'https://services3.arcgis.com/cpi3xYswHz1VWunb/ArcGIS/rest/services/address_points_2020_public/FeatureServer/0',
    fields: { address: 'address', places: ['ward'] },
    minimum: 14_000,
  },
  {
    ...ONTARIO,
    slug: 'brant',
    places: ['Brant'],
    kind: 'arcgis',
    url: 'https://services1.arcgis.com/ZG34JIhRAfwP1ItJ/arcgis/rest/services/Civic_Addressing_Open_Data_view/FeatureServer/0',
    fields: { address: 'FULL_ADDRESS', places: ['PLACE_NAME'], postalCode: 'POSTAL_CODE' },
    minimum: 13_000,
  },
  {
    ...ONTARIO,
    slug: 'lambton',
    places: [],
    kind: 'arcgis',
    url: 'https://www.lambtongis.ca/arcgis_adaptor/rest/services/OpenData/AddressPoints/MapServer/0',
    fields: {
      number: 'Add_Number',
      numberSuffix: 'AddNum_Suf',
      street: ['St_PreDir', 'St_PreTyp', 'St_Name', 'St_PosTyp', 'St_PosDir'],
      places: ['Inc_Muni'],
      postalCode: 'Post_Code',
    },
    minimum: 38_000,
  },
  {
    ...ONTARIO,
    slug: 'leeds-grenville',
    places: [],
    kind: 'arcgis',
    url: 'https://services3.arcgis.com/KQcdsE7S72bcD7R8/arcgis/rest/services/LG_CivicAddress_OpenData/FeatureServer/0',
    fields: { number: 'CIVICNUM', street: ['STREET'], places: ['MUN', 'GEOTOWNSHP'] },
    minimum: 35_000,
  },
  {
    ...ONTARIO,
    slug: 'milton',
    places: ['Milton', 'Campbellville', 'Moffat'],
    kind: 'arcgis',
    url: 'https://api.milton.ca/arcgis/rest/services/Datasets/Address_Pts/MapServer/0',
    fields: { number: 'ADDRESS_NUM', street: ['GEOSTNAME', 'STREET_TYPE', 'ST_DIR_SUFFIX'] },
    minimum: 30_000,
  },
  {
    ...ONTARIO,
    slug: 'brantford',
    places: ['Brantford'],
    kind: 'arcgis',
    url: 'https://services.arcgis.com/aji2lCmjXt0KpGzI/arcgis/rest/services/OP_Site_Addresses2/FeatureServer/0',
    fields: { address: 'FULLADDRESS', postalCode: 'POSTALCODE' },
    minimum: 25_000,
  },
  {
    ...ONTARIO,
    slug: 'lennox-addington',
    places: [],
    kind: 'arcgis',
    url: 'https://services.arcgis.com/YmmKxwNVvLQW5zcm/arcgis/rest/services/L_and_A_County_Civic_Address_Point_%28Public%29/FeatureServer/0',
    fields: { address: 'ADDRESS', places: ['BELL_MUNIC'] },
    minimum: 18_000,
  },
  {
    ...ONTARIO,
    slug: 'elgin',
    places: [],
    kind: 'arcgis',
    url: 'https://services6.arcgis.com/TCQ78XR5HqDZ1SDc/arcgis/rest/services/Elgin_Civic_Numbers_2026/FeatureServer/0',
    fields: { address: 'Address', places: ['MUNI'] },
    minimum: 16_000,
  },
  {
    ...ONTARIO,
    slug: 'frontenac',
    places: [],
    kind: 'arcgis',
    url: 'https://services2.arcgis.com/vJlmDE1PmdTcJF0N/arcgis/rest/services/Civic_Address_Points_View_2/FeatureServer/0',
    fields: { address: 'Location', places: ['Municipality'] },
    minimum: 15_000,
  },
  {
    ...ONTARIO,
    // Statistics Canada's National Address Register. Its site lets only people download it, so it is read
    // from a folder. In towns most of its points are within a house or two. In the country they can be
    // hundreds of metres off, and nothing in the file says which: of 62 building points in rural Ottawa,
    // 26 were within 50 m of the city's own.
    slug: 'statcan-on',
    places: [],
    approximate: true,
    kind: 'folder',
    filePattern: /^Address_35_.*\.csv(\.gz)?$/i,
    positions: [
      ['BG_LATITUDE', 'BG_LONGITUDE'],
      ['BF_REPPOINT_LATITUDE', 'BF_REPPOINT_LONGITUDE'],
    ],
    fields: {
      number: 'CIVIC_NO',
      numberSuffix: 'CIVIC_NO_SUFFIX',
      street: ['OFFICIAL_STREET_NAME', 'OFFICIAL_STREET_TYPE', 'OFFICIAL_STREET_DIR'],
      places: ['CSD_ENG_NAME', 'MAIL_MUN_NAME'],
      postalCode: 'MAIL_POSTAL_CODE',
    },
    minimum: 3_000_000,
  },
];
