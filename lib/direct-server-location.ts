import "server-only";

/**
 * Resolves the VPS's public IP geolocation once at startup (or lazily on first
 * call), caches it with a TTL, and returns a human-readable location label like
 * "USA · Virginia" for direct (no-proxy) sessions.
 *
 * If the geolocation API is unreachable, falls back gracefully to "USA · Direct"
 * — never crashes, never blocks startup.
 */
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h

interface GeoCache {
  label: string;
  fetchedAt: number;
}

let geoCache: GeoCache | null = null;

function fallbackLabel(): string {
  return "USA · Direct";
}

async function fetchGeoLabel(): Promise<string> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch("https://ipapi.co/json/", {
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return fallbackLabel();
    const data = (await res.json()) as {
      country_name?: string;
      region_name?: string;
      city?: string;
    };
    const country = data.country_name;
    const region = data.region_name;
    if (!country || !region) return fallbackLabel();
    return `${country} · ${region}`;
  } catch {
    return fallbackLabel();
  }
}

export async function getDirectServerLocation(): Promise<string> {
  const now = Date.now();
  if (geoCache && now - geoCache.fetchedAt < CACHE_TTL_MS) {
    return geoCache.label;
  }
  const label = await fetchGeoLabel();
  geoCache = { label, fetchedAt: now };
  return label;
}