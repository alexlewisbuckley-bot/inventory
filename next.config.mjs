import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = dirname(fileURLToPath(import.meta.url))

/**
 * Is a piece of brand artwork in the repository?
 *
 * Asked here, during the build, and baked into the bundle as a literal —
 * not asked at request time, which is where this started and where it does
 * not work. `public/` is served by the static layer and is not part of the
 * serverless function's filesystem, so a runtime `existsSync` against the
 * working directory says "no artwork" in production however many files are
 * actually deployed. The file served happily over HTTP while the server
 * rendering the page believed it was missing, and every bar fell back to the
 * typeset name.
 *
 * The build runs against the real checkout, so this is the one moment the
 * question has a reliable answer.
 */
const brandArtwork = (file) =>
  existsSync(join(projectRoot, 'public', 'brand', file)) ? 'present' : 'absent'

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  env: {
    BRAND_WORDMARK: brandArtwork('wordmark.svg'),
    BRAND_MONOGRAM: brandArtwork('monogram.svg'),
  },
  // Next's font optimiser fetches external stylesheets during the build, which
  // fails in restricted CI and air-gapped builds. The webfont is requested by
  // the browser at runtime instead, behind a full system-font fallback stack,
  // so the build has no external network dependency.
  // For production, self-host the font files and drop the <link> entirely.
  optimizeFonts: false,
  experimental: {
    optimizePackageImports: ['lucide-react', 'date-fns'],
    /*
     * A tray arrives carrying its photographs.
     *
     * Booking a tray in sends one picture per watch with the line it belongs
     * to, as a data URL, because the browser cut those pictures out of the
     * tray shot and they exist nowhere else yet. Eight watches is comfortably
     * past the 1MB a server action takes by default, and the failure is a
     * raw "Body exceeded 1mb limit" in the console with the booking lost —
     * so the limit is set to a size a real delivery fits inside.
     */
    serverActions: { bodySizeLimit: '12mb' },
  },
  // E7e: the board lives at /deals — "the pipeline is a view, not a place".
  // Permanent redirects, kept indefinitely, so bookmarks and shared links
  // from before the rename never break.
  async redirects() {
    return [
      { source: '/pipeline', destination: '/deals', permanent: true },
      { source: '/pipeline/:id', destination: '/deals/:id', permanent: true },
      // Booking in an invoice, importing a spreadsheet and attaching
      // photographs were three front doors onto one errand — here are some
      // files, put them where they go. The flows are unchanged behind the
      // single drop; only the question at the front is.
      { source: '/inventory/invoice', destination: '/inventory/add', permanent: true },
      { source: '/inventory/import', destination: '/inventory/add', permanent: true },
      { source: '/inventory/photos', destination: '/inventory/add', permanent: true },
    ]
  },
  async headers() {
    const common = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ]
    return [
      // Everything in the application refuses to be framed, which is the right
      // default for a page that can move stock or read a customer's address.
      // The one deliberate exception is below, and it is excluded here rather
      // than overridden there: two X-Frame-Options headers on one response is
      // a disagreement, and a browser settles a disagreement by refusing.
      {
        source: '/:path((?!s/[^/]+/embed).*)',
        headers: [{ key: 'X-Frame-Options', value: 'DENY' }, ...common],
      },
      { source: '/', headers: [{ key: 'X-Frame-Options', value: 'DENY' }, ...common] },
      // The embeddable shop frame exists to be put inside somebody else's
      // page, so it says so in the modern header rather than the blunt one.
      // There is nothing on it that is not already public: stock that is for
      // sale, at the price it is for sale at.
      {
        source: '/s/:token/embed',
        headers: [{ key: 'Content-Security-Policy', value: 'frame-ancestors *' }, ...common],
      },
    ]
  },
}
export default nextConfig
