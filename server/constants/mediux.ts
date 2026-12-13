/**
 * Normalises a MediUX username or profile URL to the slug MediUX uses in paths
 * (mediux.io/users/<slug>), or returns undefined if it can't be one.
 */
export const toMediuxUserKey = (input: string): string | undefined => {
  const trimmed = input.trim();
  const fromUrl = trimmed.match(/mediux\.io\/users\/([^/?#\s]+)/i)?.[1];
  const key = (fromUrl ?? trimmed).replace(/^@/, '').toLowerCase();
  return /^[a-z0-9_]+$/.test(key) ? key : undefined;
};
