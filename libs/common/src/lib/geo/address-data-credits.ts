/**
 * Whose official address files pplCRM keeps, to place an address on the map without asking Google. Each
 * licence allows copying, adapting and commercial use, and asks for the attribution below. The Help Center article "Where address locations come from" prints this list.
 *
 * What to download and how to read it is in `apps/backend/src/app/lib/gis/address-data/sources.ts`.
 */
export interface AddressDataCredit {
  slug: string;
  /** The place as people call it. */
  name: string;
  /** The words the licence asks for, without a full stop. */
  attribution: string;
  licenceUrl: string;
}

// The licences of the cities and counties were read on 2027-01-02, at the address given. The attribution of
// Statistics Canada is the one its Open Licence asks for in an adapted product.
export const ADDRESS_DATA_CREDITS = [
  {
    slug: 'toronto',
    name: 'Toronto',
    attribution: 'Contains information licensed under the Open Government Licence – Toronto',
    licenceUrl: 'https://www.toronto.ca/city-government/data-research-maps/open-data/open-data-licence/',
  },
  {
    slug: 'york',
    name: 'York Region',
    attribution:
      'Contains public sector information made available under The Regional Municipality of York’s Open Data Licence',
    licenceUrl: 'https://www.arcgis.com/sharing/rest/content/items/78cc02388af248c0b7a30eda6adfade0/data',
  },
  {
    slug: 'ottawa',
    name: 'Ottawa',
    attribution: 'Contains information licensed under the Open Government Licence – City of Ottawa',
    licenceUrl: 'https://open.ottawa.ca/pages/open-data-licence',
  },
  {
    slug: 'hamilton',
    name: 'Hamilton',
    attribution: 'Contains public sector Data made available under the City of Hamilton’s Open Data Licence',
    licenceUrl: 'https://www.hamilton.ca/city-council/data-maps/open-data/open-data-licence-terms-and-conditions',
  },
  {
    slug: 'waterloo-region',
    name: 'Waterloo Region',
    attribution: 'Contains information provided by the Regional Municipality of Waterloo under licence',
    licenceUrl: 'https://www.regionofwaterloo.ca/government-and-council/transparency-and-accountability/open-data/',
  },
  {
    slug: 'kingston',
    name: 'Kingston',
    attribution: 'Contains information licensed under the Open Data Licence – City of Kingston',
    licenceUrl: 'https://www.cityofkingston.ca/media/wtpgpkb0/gis_license_opendata.pdf',
  },
  {
    slug: 'oakville',
    name: 'Oakville',
    attribution: 'Contains information licensed under the Open Government Licence – Town of Oakville',
    licenceUrl:
      'https://www.oakville.ca/getmedia/3cb7902a-2220-433e-8aed-24f326b745b9/town-hall-oakville-open-data-licence.pdf',
  },
  {
    slug: 'greater-sudbury',
    name: 'Greater Sudbury',
    attribution: 'Contains information licensed under the Open Data Licence – City of Greater Sudbury',
    licenceUrl: 'https://www.greatersudbury.ca/city-hall/open-government/open-data/licence/',
  },
  {
    slug: 'barrie',
    name: 'Barrie',
    attribution: 'Contains information licensed under the Open Government Licence – Barrie',
    licenceUrl: 'https://www.barrie.ca/Online%20Services/PublishingImages/OpenData_Images/COB_DataLicense.pdf',
  },
  {
    slug: 'guelph',
    name: 'Guelph',
    attribution: 'Contains information licensed under the Open Government Licence – City of Guelph',
    licenceUrl: 'https://explore.guelph.ca/pages/open-data-license',
  },
  {
    slug: 'thunder-bay',
    name: 'Thunder Bay',
    attribution:
      'Contains information licensed under the Open Data Licence – The Corporation of the City of Thunder Bay',
    licenceUrl: 'https://www.thunderbay.ca/city-hall/thunder-bay-open-data/',
  },
  {
    slug: 'huron',
    name: 'Huron County',
    attribution: 'Contains information licensed under the Open Government Licence – The County of Huron',
    licenceUrl: 'https://data-huron.opendata.arcgis.com/',
  },
  {
    slug: 'dufferin',
    name: 'Dufferin County',
    attribution: 'Contains information licensed under the Open Government Licence – County of Dufferin',
    licenceUrl: 'https://www.arcgis.com/sharing/rest/content/items/fbbfe060de804d44a4e39cd51a451e35/data',
  },
  {
    slug: 'cornwall',
    name: 'Cornwall',
    attribution: 'Contains information licensed under the Open Government Licence – City of Cornwall',
    licenceUrl: 'https://www.cornwall.ca/media/5i0aznnd/city-of-cornwall-open-government-licence.pdf',
  },
  {
    slug: 'quinte-west',
    name: 'Quinte West',
    attribution: 'Contains information licensed under the Open Data Licence – City of Quinte West',
    licenceUrl: 'https://www.arcgis.com/sharing/rest/content/items/2d74bbcab91441209f5669908ec31ad6/data',
  },
  {
    slug: 'brant',
    name: 'Brant County',
    // CC0 asks for no attribution.
    attribution: 'Civic addresses published by the County of Brant (CC0)',
    licenceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  },
  {
    slug: 'lambton',
    name: 'Lambton County',
    attribution: 'Contains information licensed under the Open Government Licence - County of Lambton',
    licenceUrl: 'https://county-lambton.opendata.arcgis.com/pages/open-data-license',
  },
  {
    slug: 'leeds-grenville',
    name: 'Leeds and Grenville',
    attribution:
      'Contains information licensed under the Open Government Licence – United Counties of Leeds and Grenville',
    licenceUrl: 'https://geohub-uclg.hub.arcgis.com/pages/terms-of-use',
  },
  {
    slug: 'milton',
    name: 'Milton',
    attribution: 'Contains information licensed under the Open Government Licence – Milton',
    licenceUrl: 'https://discover-milton.hub.arcgis.com/pages/disclaimer-and-terms-of-use',
  },
  {
    slug: 'brantford',
    name: 'Brantford',
    attribution: 'Contains information licensed under the Open Data License – Brantford',
    licenceUrl: 'https://data-brantford.opendata.arcgis.com/pages/licence',
  },
  {
    slug: 'lennox-addington',
    name: 'Lennox and Addington',
    attribution: 'Contains information licensed under the Open Government Licence – County of Lennox and Addington',
    licenceUrl: 'https://open-data-hub-lennoxaddington.hub.arcgis.com/pages/terms-of-use',
  },
  {
    slug: 'elgin',
    name: 'Elgin County',
    attribution: 'Contains information licensed under the Open Government Licence – County of Elgin',
    licenceUrl: 'https://www.arcgis.com/home/item.html?id=5fa753ffb94846f886b41bb04c0d7f45',
  },
  {
    slug: 'frontenac',
    name: 'Frontenac County',
    attribution: 'Contains information licensed under the Open Government Licence – County of Frontenac',
    licenceUrl: 'https://www.arcgis.com/sharing/rest/content/items/b8d2d338adc240c9b7d78e5f615e0652/data',
  },
  {
    slug: 'statcan-on',
    name: 'Ontario, approximate (Statistics Canada)',
    attribution:
      'Adapted from Statistics Canada, National Address Register. This does not constitute an endorsement by Statistics Canada of this product',
    licenceUrl: 'https://www.statcan.gc.ca/en/reference/licence',
  },
] as const satisfies readonly AddressDataCredit[];

export type AddressDataSlug = (typeof ADDRESS_DATA_CREDITS)[number]['slug'];
