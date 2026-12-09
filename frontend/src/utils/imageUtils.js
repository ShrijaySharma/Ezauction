import { API_URL } from '../config';

// Helper function to get proper image URL
export const getImageUrl = (imagePath) => {
  if (!imagePath || typeof imagePath !== 'string') {
    return '/deafult_player.png';
  }

  const path = imagePath.trim();

  if (path === '' || path === '?') {
    return '/deafult_player.png';
  }

  // Check if it's already a full URL (http/https)
  if (path.startsWith('http://') || path.startsWith('https://')) {
    // Check for Supabase URL (Intercept with Backend Proxy or optional Cloudflare Worker CDN to bypass ISP Jio blocks)
    if (path.includes('supabase.co')) {
      const customImageProxy = import.meta.env.VITE_IMAGE_PROXY_URL?.trim();
      if (customImageProxy) {
        const cleanBase = customImageProxy.replace(/\/+$/, '');
        const sep = cleanBase.includes('?') ? '&' : '?';
        return `${cleanBase}${sep}url=${encodeURIComponent(path)}`;
      }
      // In production, route images straight to Render backend instead of Vercel's /api rewrite
      // proxy so image traffic never competes with critical auction API calls.
      const proxyBase = import.meta.env.VITE_API_URL
        ? API_URL.replace(/\/api$/, '')
        : (import.meta.env.PROD ? 'https://ezauction.onrender.com' : '');
      return `${proxyBase}/api/proxy-image?url=${encodeURIComponent(path)}`;
    }
    // Check for Google Drive URL
    const driveRegex = /(?:drive\.google\.com\/(?:file\/d\/|open\?id=)|docs\.google\.com\/uc\?id=)([a-zA-Z0-9_-]+)/;
    const driveMatch = path.match(driveRegex);
    if (driveMatch && driveMatch[1]) {
      return `https://drive.google.com/uc?export=view&id=${driveMatch[1]}`;
    }

    // If it contains localhost or 127.0.0.1, replace with current hostname
    // This is useful for local development on other devices
    if (path.includes('localhost') || path.includes('127.0.0.1')) {
      const host = window.location.hostname;
      const protocol = window.location.protocol;
      try {
        const url = new URL(path);
        // Replace ONLY hostname, keep port and path
        return `${protocol}//${host}:${url.port}${url.pathname}`;
      } catch (e) {
        // Fallback: simple replace
        return path.replace(/localhost|127\.0\.0\.1/, host);
      }
    }
    return path;
  }

  // If it's a relative path starting with /uploads, convert to full URL
  if (path.startsWith('/uploads/')) {
    const host = window.location.hostname;
    const protocol = window.location.protocol;
    const port = '4000'; // Backend port
    return `${protocol}//${host}:${port}${path}`;
  }

  return path;
};

