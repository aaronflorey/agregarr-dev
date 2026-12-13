import type MediuxAPI from '@server/api/mediux';
import type {
  MediuxBoxset,
  MediuxSet,
  MediuxSetSummary,
} from '@server/api/mediux';
import type { MediuxSettings } from '@server/lib/settings';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { findMediuxPosterUrl } from './mediuxPosters';

const MATRIX = 603;
const MATRIX_COLLECTION = 2344;

const summary = (
  id: number,
  username: string,
  downloadCount: number,
  updatedAt = '2026-01-01T00:00:00.000Z'
): MediuxSetSummary => ({
  id,
  title: `Set #${id}`,
  creator: { id: `${username}-id`, username },
  downloadCount,
  updatedAt,
});

const movieSet = (s: MediuxSetSummary, posterId?: string): MediuxSet => ({
  ...s,
  kind: 'movieSet',
  movie: {
    id: MATRIX,
    title: 'The Matrix',
    poster: posterId ? { id: posterId, extension: 'png' } : null,
  },
});

const collectionSet = (
  s: MediuxSetSummary,
  posters: { collection?: string; matrix?: string }
): MediuxSet => ({
  ...s,
  kind: 'collectionSet',
  collection: {
    id: MATRIX_COLLECTION,
    title: 'The Matrix Collection',
    poster: posters.collection
      ? { id: posters.collection, extension: 'jpg' }
      : null,
    movies: [
      {
        id: MATRIX,
        title: 'The Matrix',
        poster: posters.matrix
          ? { id: posters.matrix, extension: 'jpg' }
          : null,
      },
    ],
  },
});

const url = (id: string) => `https://img.mediux.io/assets/jpg/${id}.jpg`;

const fakeApi = ({
  movieSets = [] as MediuxSet[],
  collectionSets = [] as MediuxSet[],
  boxsets = [] as MediuxBoxset[],
}) => {
  const sets = new Map(
    [...movieSets, ...collectionSets].map((set) => [set.id, set])
  );
  const toSummary = ({
    id,
    title,
    creator,
    downloadCount,
    updatedAt,
  }: MediuxSet) => ({ id, title, creator, downloadCount, updatedAt });
  const api = {
    getTitleSets: vi.fn(async (family: string, tmdbId: number) => {
      if (family === 'movies' && tmdbId === MATRIX) {
        return movieSets.map(toSummary);
      }
      if (family === 'collections' && tmdbId === MATRIX_COLLECTION) {
        return collectionSets.map(toSummary);
      }
      return [];
    }),
    getMovie: vi.fn(async (tmdbId: number) =>
      tmdbId === MATRIX
        ? {
            id: MATRIX,
            title: 'The Matrix',
            collection: { id: MATRIX_COLLECTION },
          }
        : null
    ),
    getSet: vi.fn(async (_family: string, id: number) => sets.get(id) ?? null),
    getBoxset: vi.fn(
      async (id: number) => boxsets.find((box) => box.id === id) ?? null
    ),
  };
  return api as typeof api & MediuxAPI;
};

const settings = (overrides: Partial<MediuxSettings> = {}): MediuxSettings => ({
  preferredUsers: [],
  excludedUsers: [],
  pinnedSets: [],
  ...overrides,
});

describe('findMediuxPosterUrl', () => {
  it('picks the most downloaded set when no preferences match', async () => {
    const api = fakeApi({
      movieSets: [
        movieSet(summary(1, 'alice', 10), 'a'),
        movieSet(summary(2, 'bob', 50), 'b'),
      ],
    });

    await expect(
      findMediuxPosterUrl({ kind: 'movie', tmdbId: MATRIX }, settings(), api)
    ).resolves.toBe(url('b'));
  });

  it('uses preferred creators in list order over popularity', async () => {
    const api = fakeApi({
      movieSets: [
        movieSet(summary(1, 'Alice', 10), 'a'),
        movieSet(summary(2, 'bob', 50), 'b'),
        movieSet(summary(3, 'carol', 5), 'c'),
      ],
    });

    await expect(
      findMediuxPosterUrl(
        { kind: 'movie', tmdbId: MATRIX },
        settings({ preferredUsers: ['carol', 'alice'] }),
        api
      )
    ).resolves.toBe(url('c'));
  });

  it('skips sets without a poster and moves to the next candidate', async () => {
    const api = fakeApi({
      movieSets: [
        movieSet(summary(1, 'alice', 100)),
        movieSet(summary(2, 'bob', 50), 'b'),
      ],
    });

    await expect(
      findMediuxPosterUrl({ kind: 'movie', tmdbId: MATRIX }, settings(), api)
    ).resolves.toBe(url('b'));
  });

  it('never picks excluded creators', async () => {
    const api = fakeApi({
      movieSets: [
        movieSet(summary(1, 'alice', 100), 'a'),
        movieSet(summary(2, 'bob', 50), 'b'),
      ],
    });

    await expect(
      findMediuxPosterUrl(
        { kind: 'movie', tmdbId: MATRIX },
        settings({ excludedUsers: ['alice'], preferredUsers: ['alice'] }),
        api
      )
    ).resolves.toBe(url('b'));
  });

  it('uses a pinned set first, even from an excluded creator', async () => {
    const api = fakeApi({
      movieSets: [
        movieSet(summary(1, 'alice', 100), 'a'),
        movieSet(summary(2, 'bob', 50), 'b'),
      ],
    });

    await expect(
      findMediuxPosterUrl(
        { kind: 'movie', tmdbId: MATRIX },
        settings({
          excludedUsers: ['bob'],
          preferredUsers: ['alice'],
          pinnedSets: [{ type: 'set', id: 2 }],
        }),
        api
      )
    ).resolves.toBe(url('b'));
  });

  it("finds a movie poster inside a preferred creator's collection set", async () => {
    const api = fakeApi({
      movieSets: [movieSet(summary(1, 'alice', 100), 'a')],
      collectionSets: [
        collectionSet(summary(10, 'carol', 5), {
          matrix: 'cm',
          collection: 'cc',
        }),
      ],
    });

    await expect(
      findMediuxPosterUrl(
        { kind: 'movie', tmdbId: MATRIX },
        settings({ preferredUsers: ['carol'] }),
        api
      )
    ).resolves.toBe(url('cm'));
  });

  it("prefers a creator's own movie set over their collection set", async () => {
    const api = fakeApi({
      movieSets: [movieSet(summary(1, 'carol', 1), 'own')],
      collectionSets: [
        collectionSet(summary(10, 'carol', 500), { matrix: 'fromCollection' }),
      ],
    });

    await expect(
      findMediuxPosterUrl(
        { kind: 'movie', tmdbId: MATRIX },
        settings({ preferredUsers: ['carol'] }),
        api
      )
    ).resolves.toBe(url('own'));
  });

  it('ranks other creators by downloads across movie and collection sets', async () => {
    const api = fakeApi({
      movieSets: [movieSet(summary(1, 'alice', 30), 'own')],
      collectionSets: [
        collectionSet(summary(10, 'bob', 180), { matrix: 'popular' }),
      ],
    });

    await expect(
      findMediuxPosterUrl({ kind: 'movie', tmdbId: MATRIX }, settings(), api)
    ).resolves.toBe(url('popular'));
  });

  it('still reads the best movie set when popular collection sets lack the movie', async () => {
    const api = fakeApi({
      movieSets: [movieSet(summary(1, 'alice', 1), 'own')],
      collectionSets: [10, 11, 12, 13, 14, 15].map((id) =>
        collectionSet(summary(id, `user${id}`, 100 + id), { collection: 'c' })
      ),
    });

    await expect(
      findMediuxPosterUrl({ kind: 'movie', tmdbId: MATRIX }, settings(), api)
    ).resolves.toBe(url('own'));
  });

  it('uses a pinned boxset that covers the collection', async () => {
    const api = fakeApi({
      collectionSets: [
        collectionSet(summary(10, 'alice', 500), { collection: 'popular' }),
      ],
      boxsets: [
        {
          id: 2007,
          title: 'The Matrix Collection Boxset',
          creator: { id: 'bob-id', username: 'bob' },
          sets: [collectionSet(summary(11, 'bob', 0), { collection: 'boxed' })],
        },
      ],
    });

    await expect(
      findMediuxPosterUrl(
        { kind: 'collection', tmdbId: MATRIX_COLLECTION },
        settings({ pinnedSets: [{ type: 'boxset', id: 2007 }] }),
        api
      )
    ).resolves.toBe(url('boxed'));
    expect(api.getMovie).not.toHaveBeenCalled();
  });

  it('returns undefined when MediUX has no poster for the title', async () => {
    const api = fakeApi({});

    await expect(
      findMediuxPosterUrl({ kind: 'show', tmdbId: 1399 }, settings(), api)
    ).resolves.toBeUndefined();
  });

  it('propagates lookup failures instead of treating them as absence', async () => {
    const api = fakeApi({});
    api.getTitleSets.mockRejectedValueOnce(new Error('MediUX is down'));

    await expect(
      findMediuxPosterUrl({ kind: 'movie', tmdbId: MATRIX }, settings(), api)
    ).rejects.toThrow('MediUX is down');
  });
});
