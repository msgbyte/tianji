import axios from 'axios';

const LOOKUP_URL = 'https://itunes.apple.com/lookup';
const SEARCH_URL = 'https://itunes.apple.com/search';

export interface AppStoreAppInfo {
  id: number;
  appId: string;
  title: string;
  url: string;
  description: string;
  icon: string;
  size: string | number;
  releaseNotes?: string;
  version: string;
  score: number;
  reviews: number;
}

function cleanApp(app: Record<string, any>): AppStoreAppInfo {
  return {
    id: app.trackId,
    appId: app.bundleId,
    title: app.trackName,
    url: app.trackViewUrl,
    description: app.description,
    icon: app.artworkUrl512 || app.artworkUrl100 || app.artworkUrl60,
    size: app.fileSizeBytes,
    releaseNotes: app.releaseNotes,
    version: app.version,
    score: app.averageUserRating,
    reviews: app.userRatingCount,
  };
}

function parseSoftwareResults(data: unknown): AppStoreAppInfo[] {
  const parsed = typeof data === 'string' ? JSON.parse(data) : data;
  const results = Array.isArray((parsed as Record<string, any>)?.results)
    ? (parsed as Record<string, any>).results
    : [];

  return results
    .filter(
      (item: Record<string, any>) =>
        typeof item.wrapperType === 'undefined' ||
        item.wrapperType === 'software'
    )
    .map(cleanApp);
}

export async function fetchAppStoreApp(opts: {
  id: number;
}): Promise<AppStoreAppInfo> {
  if (!opts.id) {
    throw new Error('App Store id is required');
  }

  const url = `${LOOKUP_URL}?id=${encodeURIComponent(String(opts.id))}&country=us&entity=software`;
  const { data } = await axios.get(url);
  const results = parseSoftwareResults(data);

  if (results.length === 0) {
    throw new Error('App not found (404)');
  }

  return results[0];
}

export async function searchAppStoreApps(opts: {
  term: string;
  num?: number;
}): Promise<AppStoreAppInfo[]> {
  if (!opts.term) {
    throw new Error('Search term is required');
  }

  const limit = opts.num ?? 20;
  const url = `${SEARCH_URL}?term=${encodeURIComponent(opts.term)}&country=us&entity=software&limit=${encodeURIComponent(String(limit))}`;
  const { data } = await axios.get(url);

  return parseSoftwareResults(data).slice(0, limit);
}
