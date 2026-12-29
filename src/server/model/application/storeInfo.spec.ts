import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import axios from 'axios';
import { afterEach, describe, expect, test, vi } from 'vitest';
import gplay from 'google-play-scraper';
import { fetchAppStoreApp, searchAppStoreApps } from './appStore.js';

const require = createRequire(import.meta.url);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('appStore', () => {
  test('fetches and normalizes App Store app metadata via iTunes lookup', async () => {
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValueOnce({
      data: {
        results: [
          {
            wrapperType: 'software',
            trackId: 123456,
            bundleId: 'com.example.app',
            trackName: 'Example App',
            trackViewUrl: 'https://apps.apple.com/us/app/id123456',
            description: 'Aplicacion de prueba',
            artworkUrl512: 'https://example.com/icon-512.png',
            fileSizeBytes: '42000',
            releaseNotes: 'Correcciones menores',
            version: '2.1.0',
            averageUserRating: 4.8,
            userRatingCount: 320,
          },
        ],
      },
    } as any);

    const res = await fetchAppStoreApp({ id: 123456 });

    expect(getSpy).toHaveBeenCalledWith(
      'https://itunes.apple.com/lookup?id=123456&country=us&entity=software'
    );
    expect(res).toEqual({
      id: 123456,
      appId: 'com.example.app',
      title: 'Example App',
      url: 'https://apps.apple.com/us/app/id123456',
      description: 'Aplicacion de prueba',
      icon: 'https://example.com/icon-512.png',
      size: '42000',
      releaseNotes: 'Correcciones menores',
      version: '2.1.0',
      score: 4.8,
      reviews: 320,
    });
  });

  test('searches App Store apps via the public iTunes search API', async () => {
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValueOnce({
      data: {
        results: [
          {
            wrapperType: 'software',
            trackId: 111,
            bundleId: 'com.example.one',
            trackName: 'App Uno',
            artworkUrl100: 'https://example.com/1.png',
          },
          {
            wrapperType: 'software',
            trackId: 222,
            bundleId: 'com.example.two',
            trackName: 'App Dos',
            artworkUrl60: 'https://example.com/2.png',
          },
        ],
      },
    } as any);

    const results = await searchAppStoreApps({ term: 'example', num: 2 });

    expect(getSpy).toHaveBeenCalledWith(
      'https://itunes.apple.com/search?term=example&country=us&entity=software&limit=2'
    );
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      id: 111,
      appId: 'com.example.one',
      title: 'App Uno',
      icon: 'https://example.com/1.png',
    });
  });

  test('throws 404 when App Store lookup returns no software results', async () => {
    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      data: { results: [] },
    } as any);

    await expect(fetchAppStoreApp({ id: 999999 })).rejects.toThrow(
      'App not found (404)'
    );
  });
});

describe('google-play-scraper cheerio-free patch', () => {
  test('converts HTML descriptions to plain text without cheerio', async () => {
    const gplayEntry = require.resolve('google-play-scraper');
    const helperUrl = pathToFileURL(
      path.join(path.dirname(gplayEntry), 'lib/utils/mappingHelpers.js')
    ).href;
    const mod = await import(/* @vite-ignore */ helperUrl);
    const helper = mod.default;

    expect(
      helper.descriptionText(
        'Hola &amp; bienvenido<br><b>Linea 2</b><br/>&#39;Fin&#39;'
      )
    ).toBe("Hola & bienvenido\r\nLinea 2\r\n'Fin'");
  });
});

describe('storeInfo', () => {
  test.runIf(process.env.GOOGLEPLAY_STORE_ID)(
    'finds an app by its Google Play package ID',
    async () => {
      const apps = await gplay.search({
        term: process.env.GOOGLEPLAY_STORE_ID!,
        num: 20,
      });

      expect(apps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            appId: process.env.GOOGLEPLAY_STORE_ID!,
            title: expect.any(String),
            icon: expect.any(String),
          }),
        ])
      );
    },
    30_000
  );

  test.runIf(process.env.GOOGLEPLAY_STORE_ID)('google play', async () => {
    const res = await gplay.app({
      appId: process.env.GOOGLEPLAY_STORE_ID!,
    });

    const info = {
      appId: res.appId,
      title: res.title,
      description: res.description,
      releaseNotes: res.recentChanges ?? '',
      url: res.url,
      downloads: res.maxInstalls,
      score: res.score,
      ratingCount: res.ratings,
      reviews: res.reviews,
      version: res.version,
      size: Number(res.size),
    };

    expect(info).not.toBeNull();
    expect(res).not.toBeNull();
  });
});
