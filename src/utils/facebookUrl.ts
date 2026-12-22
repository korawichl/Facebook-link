export type FacebookLinkType =
  | 'group'
  | 'watch'
  | 'share_video'
  | 'reel'
  | 'permalink'
  | 'fb_watch';

export interface FacebookUrlValidation {
  valid: boolean;
  normalizedUrl: string;
  linkType: FacebookLinkType | 'none';
  likelyPrivateGroup: boolean;
  groupHint: string;
  error?: string;
}

const FACEBOOK_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'mbasic.facebook.com',
  'fb.watch',
  'www.fb.watch',
]);

/**
 * Validates supported Facebook video URL patterns locally without making
 * any network requests, scraping, or touching Facebook authentication.
 */
export function validateFacebookUrl(rawInput: string): FacebookUrlValidation {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      normalizedUrl: '',
      linkType: 'none',
      likelyPrivateGroup: false,
      groupHint: '',
      error: 'Please paste a Facebook video URL.',
    };
  }

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      valid: false,
      normalizedUrl: '',
      linkType: 'none',
      likelyPrivateGroup: false,
      groupHint: '',
      error: 'Invalid URL format. Check that you copied the complete link.',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      valid: false,
      normalizedUrl: '',
      linkType: 'none',
      likelyPrivateGroup: false,
      groupHint: '',
      error: 'Only http:// and https:// Facebook URLs are supported.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!FACEBOOK_HOSTS.has(host)) {
    return {
      valid: false,
      normalizedUrl: '',
      linkType: 'none',
      likelyPrivateGroup: false,
      groupHint: '',
      error:
        'Only supported Facebook domains (facebook.com, m.facebook.com, fb.watch) are accepted.',
    };
  }

  // Upgrade http to https for safe opening
  parsed.protocol = 'https:';
  const path = parsed.pathname.toLowerCase();

  // fb.watch/<id>
  if (host === 'fb.watch' || host === 'www.fb.watch') {
    if (path === '/' || path.length < 2) {
      return {
        valid: false,
        normalizedUrl: '',
        linkType: 'none',
        likelyPrivateGroup: false,
        groupHint: '',
        error: 'Incomplete fb.watch link. Copy the full short URL.',
      };
    }
    return {
      valid: true,
      normalizedUrl: parsed.toString(),
      linkType: 'fb_watch',
      likelyPrivateGroup: false,
      groupHint: '',
    };
  }

  // facebook.com/groups/...
  if (path.startsWith('/groups/')) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const rawGroup = segments[1] ?? '';
    const groupHint =
      rawGroup && !/^\d+$/.test(rawGroup)
        ? decodeURIComponent(rawGroup).replace(/[-_]+/g, ' ')
        : rawGroup
          ? `Group #${rawGroup}`
          : '';
    return {
      valid: true,
      normalizedUrl: parsed.toString(),
      linkType: 'group',
      likelyPrivateGroup: true,
      groupHint,
    };
  }

  // facebook.com/watch/
  if (path.startsWith('/watch')) {
    return {
      valid: true,
      normalizedUrl: parsed.toString(),
      linkType: 'watch',
      likelyPrivateGroup: false,
      groupHint: '',
    };
  }

  // facebook.com/share/v/
  if (path.startsWith('/share/v/')) {
    return {
      valid: true,
      normalizedUrl: parsed.toString(),
      linkType: 'share_video',
      likelyPrivateGroup: false,
      groupHint: '',
    };
  }

  // facebook.com/reel/
  if (path.startsWith('/reel/')) {
    return {
      valid: true,
      normalizedUrl: parsed.toString(),
      linkType: 'reel',
      likelyPrivateGroup: false,
      groupHint: '',
    };
  }

  // facebook.com/permalink.php
  if (path.startsWith('/permalink.php')) {
    return {
      valid: true,
      normalizedUrl: parsed.toString(),
      linkType: 'permalink',
      likelyPrivateGroup: false,
      groupHint: '',
    };
  }

  // Also allow /<page>/videos/<id> if pasted from desktop Facebook
  if (/\/videos\/\d+/.test(path)) {
    return {
      valid: true,
      normalizedUrl: parsed.toString(),
      linkType: 'watch',
      likelyPrivateGroup: false,
      groupHint: '',
    };
  }

  return {
    valid: false,
    normalizedUrl: '',
    linkType: 'none',
    likelyPrivateGroup: false,
    groupHint: '',
    error:
      'Unsupported Facebook URL path. Supported formats: /groups/, /watch/, /share/v/, /reel/, /permalink.php, or fb.watch.',
  };
}

export function getLinkTypeLabel(type: string): string {
  switch (type) {
    case 'group':
      return 'Facebook Group';
    case 'watch':
      return 'Facebook Watch';
    case 'share_video':
      return 'Shared Video';
    case 'reel':
      return 'Facebook Reel';
    case 'permalink':
      return 'Permalink';
    case 'fb_watch':
      return 'fb.watch';
    default:
      return 'Local Video';
  }
}
