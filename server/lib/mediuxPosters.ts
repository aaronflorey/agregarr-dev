import type {
  MediuxImage,
  MediuxSet,
  MediuxSetFamily,
  MediuxSetSummary,
} from '@server/api/mediux';
import MediuxAPI, { mediuxImageUrl } from '@server/api/mediux';
import type { MediuxSettings } from '@server/lib/settings';
import logger from '@server/logger';

export interface MediuxPosterTarget {
  kind: 'movie' | 'show' | 'collection';
  tmdbId: number;
}

export interface MediuxCandidate {
  summary: MediuxSetSummary;
  family: MediuxSetFamily;
  // A movie's own sets rank above its collection's sets for the same creator
  ownSet: boolean;
}

// Popular titles have dozens of sets; summaries carry no images, so stop after this many bodies per tier
const MAX_SET_READS_PER_TIER = 5;

const posterInSet = (
  set: MediuxSet,
  target: MediuxPosterTarget
): MediuxImage | undefined => {
  switch (set.kind) {
    case 'movieSet':
      return target.kind === 'movie' && set.movie?.id === target.tmdbId
        ? set.movie.poster ?? undefined
        : undefined;
    case 'showSet':
      return target.kind === 'show' && set.show?.id === target.tmdbId
        ? set.show.poster ?? undefined
        : undefined;
    case 'collectionSet':
      if (target.kind === 'collection') {
        return set.collection?.id === target.tmdbId
          ? set.collection.poster ?? undefined
          : undefined;
      }
      if (target.kind === 'movie') {
        return (
          set.collection?.movies?.find((movie) => movie.id === target.tmdbId)
            ?.poster ?? undefined
        );
      }
      return undefined;
  }
};

const byPopularity = (a: MediuxCandidate, b: MediuxCandidate): number =>
  (b.summary.downloadCount ?? 0) - (a.summary.downloadCount ?? 0) ||
  Date.parse(b.summary.updatedAt) - Date.parse(a.summary.updatedAt);

// Within one creator, a movie's own set is the one they made for it, so it beats their collection set
const byOwnSetThenPopularity = (
  a: MediuxCandidate,
  b: MediuxCandidate
): number => Number(b.ownSet) - Number(a.ownSet) || byPopularity(a, b);

/**
 * Orders the candidate sets by the configured priority: preferred creators in
 * their configured order, then every other non-excluded creator by popularity.
 * Pinned sets and boxsets are handled separately because they can come from outside this list.
 */
export const rankMediuxCandidates = (
  candidates: readonly MediuxCandidate[],
  settings: Pick<MediuxSettings, 'preferredUsers' | 'excludedUsers'>
): MediuxCandidate[][] => {
  const creatorKey = (candidate: MediuxCandidate) =>
    candidate.summary.creator.username.toLowerCase();
  const excluded = new Set(settings.excludedUsers);
  const preferred = settings.preferredUsers.filter(
    (user) => !excluded.has(user)
  );
  const preferredSet = new Set(preferred);

  const tiers = preferred.map((user) =>
    candidates
      .filter((c) => creatorKey(c) === user)
      .sort(byOwnSetThenPopularity)
  );
  tiers.push(
    candidates
      .filter(
        (c) => !excluded.has(creatorKey(c)) && !preferredSet.has(creatorKey(c))
      )
      .sort(byPopularity)
  );
  return tiers.filter((tier) => tier.length > 0);
};

const familyForTarget = (kind: MediuxPosterTarget['kind']): MediuxSetFamily =>
  kind === 'movie'
    ? 'movie-set'
    : kind === 'show'
    ? 'show-set'
    : 'collection-set';

const titleFamily = (kind: MediuxPosterTarget['kind']) =>
  kind === 'movie' ? 'movies' : kind === 'show' ? 'shows' : 'collections';

async function listCandidates(
  api: MediuxAPI,
  target: MediuxPosterTarget
): Promise<MediuxCandidate[]> {
  const own = (
    await api.getTitleSets(titleFamily(target.kind), target.tmdbId)
  ).map(
    (summary): MediuxCandidate => ({
      summary,
      family: familyForTarget(target.kind),
      ownSet: true,
    })
  );
  if (target.kind !== 'movie') return own;

  // Many creators publish movie posters only inside their collection sets
  const movie = await api.getMovie(target.tmdbId);
  if (!movie?.collection) return own;
  const collectionSets = await api.getTitleSets(
    'collections',
    movie.collection.id
  );
  return [
    ...own,
    ...collectionSets.map(
      (summary): MediuxCandidate => ({
        summary,
        family: 'collection-set',
        ownSet: false,
      })
    ),
  ];
}

async function posterFromCandidate(
  api: MediuxAPI,
  candidate: MediuxCandidate,
  target: MediuxPosterTarget
): Promise<MediuxImage | undefined> {
  const set = await api.getSet(candidate.family, candidate.summary.id);
  return set ? posterInSet(set, target) : undefined;
}

// One client so its rate limit covers every concurrent overlay worker
let mediuxApi: MediuxAPI | undefined;
const sharedApi = (): MediuxAPI => (mediuxApi ??= new MediuxAPI());

/**
 * Picks the MediUX poster for a movie, show or TMDB collection: pinned sets and
 * boxsets first, then preferred creators in order, then the most downloaded set.
 * Returns undefined when MediUX has no usable poster; lookup failures throw.
 */
export async function findMediuxPosterUrl(
  target: MediuxPosterTarget,
  settings: MediuxSettings,
  api: MediuxAPI = sharedApi()
): Promise<string | undefined> {
  const candidates = await listCandidates(api, target);
  const tried = new Set<number>();

  for (const pinned of settings.pinnedSets) {
    if (pinned.type === 'boxset') {
      const boxset = await api.getBoxset(pinned.id);
      const sets = [...(boxset?.sets ?? [])].sort(
        (a, b) =>
          Number(b.kind !== 'collectionSet') -
          Number(a.kind !== 'collectionSet')
      );
      for (const set of sets) {
        const poster = posterInSet(set, target);
        if (poster) return mediuxImageUrl(poster);
      }
      continue;
    }

    const candidate = candidates.find((c) => c.summary.id === pinned.id);
    if (!candidate) continue;
    tried.add(candidate.summary.id);
    const poster = await posterFromCandidate(api, candidate, target);
    if (poster) return mediuxImageUrl(poster);
  }

  for (const tier of rankMediuxCandidates(candidates, settings)) {
    const remaining = tier.filter((c) => !tried.has(c.summary.id));
    const untried = remaining.slice(0, MAX_SET_READS_PER_TIER);
    // Collection sets that skip this movie mustn't use up the reads before its own sets are tried
    const bestOwnSet = remaining.find((c) => c.ownSet);
    if (bestOwnSet && !untried.includes(bestOwnSet)) untried.push(bestOwnSet);
    for (const candidate of untried) {
      tried.add(candidate.summary.id);
      const poster = await posterFromCandidate(api, candidate, target);
      if (poster) {
        logger.debug('Selected MediUX poster', {
          label: 'MediUX',
          target,
          setId: candidate.summary.id,
          creator: candidate.summary.creator.username,
        });
        return mediuxImageUrl(poster);
      }
    }
  }

  return undefined;
}
