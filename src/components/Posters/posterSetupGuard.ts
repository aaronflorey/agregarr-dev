import type { BasePosterSource } from '@server/lib/settings';
export type PlexContinueAction = 'confirm' | 'save';

export function getPlexContinueAction({
  isInitialSetup,
  selectedSource,
}: {
  isInitialSetup: boolean;
  selectedSource: BasePosterSource;
}): PlexContinueAction {
  return isInitialSetup && selectedSource === 'plex' ? 'confirm' : 'save';
}
