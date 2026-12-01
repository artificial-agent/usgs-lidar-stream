import { describe, expect, it } from 'vitest';
import { parseAcquisitionYear } from '../../src/catalog/catalog';
import { displayName, surveyName } from '../../src/catalog/displayName';
import { nearestSurvey } from '../../src/catalog/nearest';
import { bboxOfRings, type Polygon } from '../../src/geo/polygon';

const name = (id: string): string => displayName(id, parseAcquisitionYear(id));

describe('survey display names', () => {
  it('turns survey ids into readable names', () => {
    expect(name('USGS_LPC_CO_SoPlatteRiver_Lot5_2013_LAS_2015')).toBe('CO South Platte River Lot 5, 2013');
    expect(name('CO_Denver_2008')).toBe('CO Denver, 2008');
    expect(name('CO_DRCOG_2_2020')).toBe('CO DRCOG 2, 2020');
    expect(name('USGS_LPC_CO_Central_Western_2016_LAS_2018')).toBe('CO Central Western, 2016');
    expect(name('WY_GrandTetonNP_2_D22')).toBe('WY Grand Teton National Park 2, 2022');
    expect(name('CA_SanFrancisco_1_B23')).toBe('CA San Francisco 1, 2023');
    expect(name('IN_Statewide-LawrenceCo_2011')).toBe('IN Statewide Lawrence County, 2011');
    expect(name('USGS_LPC_TN_ShelbyCo_2017_LAS_2019')).toBe('TN Shelby County, 2017');
    expect(name('WI_StWide_2_Pierce_2021')).toBe('WI Statewide 2 Pierce, 2021');
    expect(name('OR_SWCentralSycan_1_B21')).toBe('OR SW Central Sycan 1, 2021');
    expect(name('WI_Oshkosh_3Rivers_B2_2018')).toBe('WI Oshkosh 3 Rivers B2, 2018');
  });
  it('keeps all-capital codes and state pairs', () => {
    expect(name('IL_8County_PlusChampaign_B3_QL1_2019')).toBe('IL 8 County Plus Champaign B3 QL1, 2019');
    expect(name('AR-TN_NRCS_CaneCreek_2010')).toBe('AR-TN NRCS Cane Creek, 2010');
    expect(name('AZ_USFS_3DEP_Processing_2019')).toBe('AZ USFS 3DEP Processing, 2019');
  });
  it('shows a year range and a name without a year', () => {
    expect(name('FL_Elgin_2006-2008')).toBe('FL Elgin, 2006–2008');
    expect(surveyName('XX_Somewhere', null)).toEqual({ title: 'XX Somewhere', place: 'XX Somewhere', years: '' });
  });
  it('has no space inside the place name that could break a raw id', () => {
    for (const id of ['USGS_LPC_MO_AR_Miss_Laud_UTM16_2014_LAS_2016', 'NC_HurricaneFlorence_5_2020'])
      expect(name(id)).not.toMatch(/_|\s{2}/);
  });
});

/** A square ring, interleaved x, y. */
const square = (x0: number, y0: number, s: number): Polygon => [new Float64Array([x0, y0, x0 + s, y0, x0 + s, y0 + s, x0, y0 + s, x0, y0])];
const survey = (id: string, ...polygons: Polygon[]) => ({ id, polygons, polygonBboxes: polygons.map((p) => bboxOfRings(p)) });

describe('nearest survey', () => {
  const a = survey('a', square(0, 0, 10));
  const b = survey('b', square(100, 0, 10), square(30, 30, 5));
  it('finds the footprint with the nearest edge and the point on it', () => {
    const n = nearestSurvey([a, b], 50, 5)!;
    // b's small square at (30..35, 30..35) is nearer than its big one and than a.
    expect(n.survey.id).toBe('b');
    expect(n.x).toBeCloseTo(35);
    expect(n.y).toBeCloseTo(30);
    expect(n.distance).toBeCloseTo(Math.hypot(15, 25));
  });
  it('returns the query point with distance 0 inside a footprint', () => {
    expect(nearestSurvey([a, b], 5, 5)).toEqual({ survey: a, distance: 0, x: 5, y: 5 });
  });
  it('measures to the hole edge for a point in a hole', () => {
    const holed = survey('h', [square(0, 0, 100)[0]!, square(40, 40, 20)[0]!]);
    const n = nearestSurvey([holed], 50, 45)!;
    expect(n.distance).toBeCloseTo(5);
  });
  it('returns null without surveys', () => {
    expect(nearestSurvey([], 0, 0)).toBeNull();
  });
});
