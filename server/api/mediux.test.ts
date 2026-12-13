import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get, create } = vi.hoisted(() => {
  const get = vi.fn();
  return { get, create: vi.fn(() => ({ get })) };
});

vi.mock('axios', () => ({
  default: {
    create,
    isAxiosError: (error: { isAxiosError?: boolean }) => !!error.isAxiosError,
  },
}));
vi.mock('axios-rate-limit', () => ({
  default: (instance: unknown) => instance,
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import cacheManager from '@server/lib/cache';
import MediuxAPI, { MediuxRateLimitError } from './mediux';

const httpError = (status: number, headers: Record<string, string> = {}) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, headers },
  });

// Trimmed from GET https://api.mediux.io/movies/603/sets
const matrixSets = {
  data: [
    {
      id: 28860,
      title: 'Set #28860',
      creator: {
        id: 'd110c417-b1d3-4572-a702-74815c635b00',
        username: 'r3draid3r04',
      },
      language: 'en',
      downloadCount: 30,
      downloadAverage: 15,
      createdAt: '2024-12-05T14:21:49.000Z',
      updatedAt: '2024-12-05T14:21:49.000Z',
    },
  ],
};

describe('MediuxAPI', () => {
  beforeEach(() => {
    vi.useRealTimers();
    get.mockReset();
    cacheManager.getCache('mediux').flush();
  });

  it('unwraps the data envelope', async () => {
    get.mockResolvedValueOnce({ data: matrixSets });

    const sets = await new MediuxAPI().getTitleSets('movies', 603);

    expect(get).toHaveBeenCalledWith('/movies/603/sets', undefined);
    expect(sets).toEqual(matrixSets.data);
  });

  it('treats a 404 as no sets and remembers the miss', async () => {
    get.mockRejectedValueOnce(httpError(404));
    const api = new MediuxAPI();

    await expect(api.getTitleSets('shows', 1)).resolves.toEqual([]);
    await expect(api.getTitleSets('shows', 1)).resolves.toEqual([]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('pauses every lookup after a 429 until Retry-After passes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T00:00:00Z'));
    get.mockRejectedValueOnce(httpError(429, { 'retry-after': '120' }));

    await expect(new MediuxAPI().getSet('movie-set', 1)).rejects.toBeInstanceOf(
      MediuxRateLimitError
    );
    await expect(new MediuxAPI().getSet('movie-set', 2)).rejects.toBeInstanceOf(
      MediuxRateLimitError
    );
    expect(get).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2026-12-13T00:02:01Z'));
    get.mockResolvedValueOnce({ data: { data: null } });
    await expect(new MediuxAPI().getSet('movie-set', 2)).resolves.toBeNull();
  });

  it('rethrows server errors rather than reporting absence', async () => {
    get.mockRejectedValueOnce(httpError(500));

    await expect(new MediuxAPI().getMovie(603)).rejects.toThrow('500');
  });
});
