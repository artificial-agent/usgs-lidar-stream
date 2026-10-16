import { describe, expect, it } from 'vitest';
import { buildGeocodeUrl, MAX_PLACE_ZOOM, parseGeocodeResults, placeZoom, POSTCODE_ZOOM, usesCentre } from '../../src/geocode/geocode';

const params = (url: string): URLSearchParams => new URL(url).searchParams;

describe('buildGeocodeUrl', () => {
  it('searches free text in the United States', () => {
    const p = params(buildGeocodeUrl('  Boulder,   CO ')!);
    expect(p.get('q')).toBe('Boulder, CO');
    expect(p.get('countrycodes')).toBe('us');
    expect(p.get('format')).toBe('jsonv2');
    expect(p.has('postalcode')).toBe(false);
  });
  it('searches postal codes for 5-digit and ZIP+4 queries', () => {
    expect(params(buildGeocodeUrl('80202')!).get('postalcode')).toBe('80202');
    expect(params(buildGeocodeUrl('80202-1234')!).get('postalcode')).toBe('80202');
    expect(params(buildGeocodeUrl('802021')!).get('q')).toBe('802021');
  });
  it('returns null for an empty query', () => {
    expect(buildGeocodeUrl('   ')).toBeNull();
  });
});

const sample = [
  {
    lat: '40.0149856',
    lon: '-105.2705450',
    addresstype: 'city',
    display_name: 'Boulder, Boulder County, Colorado, United States',
    boundingbox: ['39.9569362', '40.0944658', '-105.3014509', '-105.1780988'],
  },
  { lat: '39.75', lon: '-104.99', addresstype: 'postcode', display_name: '80202, Denver, Colorado, United States', boundingbox: ['39.5', '39.9', '-105.2', '-104.7'] },
  { lat: 'x', lon: '-1' },
  null,
];

describe('parseGeocodeResults', () => {
  const places = parseGeocodeResults(sample);
  it('reads label, kind, point and bbox, and skips malformed entries', () => {
    expect(places).toHaveLength(2);
    expect(places[0]).toEqual({
      label: 'Boulder, Boulder County, Colorado',
      kind: 'city',
      lng: -105.270545,
      lat: 40.0149856,
      bbox: [-105.3014509, 39.9569362, -105.1780988, 40.0944658],
    });
  });
  it('returns nothing for a non-array response', () => {
    expect(parseGeocodeResults({ error: 'x' })).toEqual([]);
  });
  it('uses the point as bbox when the bbox is missing', () => {
    const [p] = parseGeocodeResults([{ lat: '1', lon: '2', type: 'peak', display_name: 'A' }]);
    expect(p!.bbox).toEqual([2, 1, 2, 1]);
    expect(p!.kind).toBe('peak');
    expect(usesCentre(p!)).toBe(true);
  });
});

describe('placeZoom', () => {
  const [city, zip] = parseGeocodeResults(sample) as [ReturnType<typeof parseGeocodeResults>[0], ReturnType<typeof parseGeocodeResults>[0]];
  it('uses a fixed zoom at the centre of a postal code', () => {
    expect(usesCentre(zip)).toBe(true);
    expect(placeZoom(zip, 9)).toBe(POSTCODE_ZOOM);
  });
  it('fits other places, with a maximum zoom', () => {
    expect(usesCentre(city)).toBe(false);
    expect(placeZoom(city, 11.2)).toBe(11.2);
    expect(placeZoom(city, 18)).toBe(MAX_PLACE_ZOOM);
    expect(placeZoom(city, NaN)).toBe(MAX_PLACE_ZOOM);
  });
});
