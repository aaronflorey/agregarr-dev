import ExternalAPI from '@server/api/externalapi';
import cacheManager from '@server/lib/cache';
import { getAppVersion } from '@server/utils/appVersion';
import axios from 'axios';

const MEDIUX_API_URL = 'https://api.mediux.io';
const MEDIUX_IMAGE_URL = 'https://img.mediux.io';

// Seconds; set bodies and title set lists change rarely, so one overlay run's worth is plenty
const CACHE_TTL = 6 * 60 * 60;
const MISS_TTL = 60 * 60;
// MediUX asks clients to back off for 10 minutes on a 429 that carries no Retry-After
const DEFAULT_RATE_LIMIT_PAUSE_MS = 10 * 60 * 1000;

export type MediuxSetKind = 'movieSet' | 'showSet' | 'collectionSet';
export type MediuxTitleFamily = 'movies' | 'shows' | 'collections';
export type MediuxSetFamily = 'movie-set' | 'show-set' | 'collection-set';

export interface MediuxImage {
  id: string;
  extension: string;
  language?: string | null;
}

export interface MediuxCreator {
  id: string;
  username: string;
}

export interface MediuxSetSummary {
  id: number;
  title: string;
  creator: MediuxCreator;
  downloadCount?: number | null;
  updatedAt: string;
}

export interface MediuxTitleArtwork {
  id: number;
  title: string;
  poster?: MediuxImage | null;
  movies?: MediuxTitleArtwork[] | null;
}

export interface MediuxSet extends MediuxSetSummary {
  kind: MediuxSetKind;
  movie?: MediuxTitleArtwork | null;
  show?: MediuxTitleArtwork | null;
  collection?: MediuxTitleArtwork | null;
}

export interface MediuxBoxset {
  id: number;
  title: string;
  creator: MediuxCreator;
  sets: MediuxSet[];
}

export interface MediuxMovieInfo {
  id: number;
  title: string;
  collection?: { id: number } | null;
}

export class MediuxRateLimitError extends Error {
  constructor(public readonly retryAt: number) {
    super(
      `MediUX asked Agregarr to slow down; lookups resume at ${new Date(
        retryAt
      ).toISOString()}`
    );
    this.name = 'MediuxRateLimitError';
  }
}

// Shared by every client instance so one 429 pauses all MediUX lookups
let pausedUntil = 0;

const parseRetryAfter = (value: unknown): number => {
  if (typeof value === 'string' && value.trim()) {
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Date.now() + seconds * 1000;
    const date = Date.parse(value);
    if (!Number.isNaN(date)) return date;
  }
  return Date.now() + DEFAULT_RATE_LIMIT_PAUSE_MS;
};

export const mediuxImageUrl = (image: MediuxImage): string =>
  `${MEDIUX_IMAGE_URL}/assets/jpg/${image.id}.jpg`;

class MediuxAPI extends ExternalAPI {
  constructor() {
    super(
      MEDIUX_API_URL,
      {},
      {
        nodeCache: cacheManager.getCache('mediux').data,
        headers: { 'User-Agent': `agregarr/${getAppVersion()}` },
        timeout: 20000,
        rateLimit: { maxRPS: 5, maxRequests: 10 },
      }
    );
  }

  /**
   * Returns the response's data, or null when MediUX doesn't have the resource.
   * Misses are cached; rate limits and other failures throw, since they are not absence.
   */
  private async getData<T>(path: string): Promise<T | null> {
    const missKey = `miss:${path}`;
    if (this.cache?.get(missKey)) return null;

    if (Date.now() < pausedUntil) {
      throw new MediuxRateLimitError(pausedUntil);
    }

    try {
      const body = await this.get<{ data: T | null }>(
        path,
        undefined,
        CACHE_TTL
      );
      return body.data;
    } catch (error) {
      if (!axios.isAxiosError(error) || !error.response) throw error;

      const { status, headers } = error.response;
      if (status === 404 || status === 410) {
        this.cache?.set(missKey, true, MISS_TTL);
        return null;
      }
      if (status === 429) {
        pausedUntil = parseRetryAfter(headers['retry-after']);
        throw new MediuxRateLimitError(pausedUntil);
      }
      throw error;
    }
  }

  public async getTitleSets(
    family: MediuxTitleFamily,
    tmdbId: number
  ): Promise<MediuxSetSummary[]> {
    return (
      (await this.getData<MediuxSetSummary[]>(`/${family}/${tmdbId}/sets`)) ??
      []
    );
  }

  public getMovie(tmdbId: number): Promise<MediuxMovieInfo | null> {
    return this.getData<MediuxMovieInfo>(`/movies/${tmdbId}`);
  }

  public getSet(
    family: MediuxSetFamily,
    setId: number
  ): Promise<MediuxSet | null> {
    return this.getData<MediuxSet>(`/${family}/${setId}`);
  }

  public getBoxset(boxsetId: number): Promise<MediuxBoxset | null> {
    return this.getData<MediuxBoxset>(`/boxsets/${boxsetId}`);
  }
}

export default MediuxAPI;
