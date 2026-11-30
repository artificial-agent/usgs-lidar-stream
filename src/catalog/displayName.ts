/**
 * Readable names for 3DEP survey ids. Pure.
 *
 * `USGS_LPC_CO_SoPlatteRiver_Lot5_2013_LAS_2015` becomes
 * `CO South Platte River Lot 5, 2013`. The raw id stays available for
 * tooltips; it is the key in the index and in the data bucket.
 */

/** Words that the survey ids shorten. Only safe, unambiguous ones. */
const EXPANSIONS: Readonly<Record<string, string>> = {
  Co: 'County',
  Cnty: 'County',
  So: 'South',
  NP: 'National Park',
  StWide: 'Statewide',
};

/** A year or a year range between separators, for example `2013` or `2006-2008`. */
const YEAR_TOKEN = /^(?:19|20)\d\d(?:-(?:19|20)\d\d)?$/;

/** Splits `SoPlatteRiver` into `So Platte River` and `Lot5` into `Lot 5`; all-caps tokens such as `QL1` stay. */
function splitWords(token: string): string[] {
  if (!/[a-z]/.test(token)) return [token];
  return token
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .split(' ');
}

export interface SurveyName {
  /** The readable name, with the year at the end: `CO Denver, 2008`. */
  readonly title: string;
  /** The name without the year. */
  readonly place: string;
  /** The year text: `2013`, `2006–2008`, or '' when the id has no year. */
  readonly years: string;
}

/**
 * Readable parts of a survey id. `year` is the acquisition year from the
 * index (see `parseAcquisitionYear`); it is the year that shows when the id
 * holds no year range.
 */
export function surveyName(id: string, year: number | null): SurveyName {
  let rest = id.replace(/^USGS_LPC_/, '').replace(/_LAS_(?:19|20)\d\d$/, '');
  // USGS work-unit suffix, for example `_D22`: a fiscal year, which `year` already holds.
  rest = rest.replace(/_[A-D]\d\d$/, '');
  let range = '';
  const words: string[] = [];
  rest.split('_').forEach((token, i) => {
    if (YEAR_TOKEN.test(token)) {
      if (token.includes('-')) range = token.replace('-', '–');
      return;
    }
    // The first token is a state code (`CO`, `AR-TN`): keep it as it is.
    const parts = i === 0 ? [token] : token.split('-').flatMap((t) => (EXPANSIONS[t] ? [t] : splitWords(t)));
    for (const p of parts) if (p) words.push(EXPANSIONS[p] ?? p);
  });
  const place = words.join(' ') || id;
  const years = range || (year === null ? '' : String(year));
  return { title: years ? `${place}, ${years}` : place, place, years };
}

/** The readable name with the year: `CO South Platte River Lot 5, 2013`. */
export function displayName(id: string, year: number | null): string {
  return surveyName(id, year).title;
}
